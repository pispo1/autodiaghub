import { decodeDtc, OBDReplyError, prepareOBD, replyLines, vehicleReplyLines } from './obd.mjs';
import { respondingModules } from './history.mjs';

import { correlatePsaIdentity, definitionPath, identifiedPsaModelKey, inspectPsaParameter, parameterRows } from './psa-decode.mjs';
export { decodePsaParameter, formatHex } from './psa-decode.mjs';

const canId = /^[1-7][0-9A-F]{2}$/;
const readRequest = /^(?:22[0-9A-F]{4}|21[0-9A-F]{2}|190209|17FF00)$/;
const rawResetRequest = /^110[1-5]$/;
const rawRoutineRequest = /^310[1-3][0-9A-F]{4}(?:[0-9A-F]{2})*$/;
const probeSetting = /^AT(?:TP6|H1|CAF1|CFC1|D0|S1|V[01]|AT[012]|ST[0-9A-F]{2}|(?:SH|CRA|FCSH)[1-7][0-9A-F]{2}|FCSD30[0-9A-F]{4}|FCSM[01])$/;
const probeSessionEnd = new Map([['1003', '1001'], ['10C0', '1081'], ['81', '82']]);
const probeSessionCommands = new Set([...probeSessionEnd.keys(), ...probeSessionEnd.values()]);
const dtcServices = {
  UDS: { read: '190209', clear: '14FFFFFF' },
  'KWP-PSA2000': { read: '17FF00', clear: '14FF00' },
};
const rawFaultRead = '1902FF';
const hex = (value) => value.toString(16).toUpperCase().padStart(2, '0');

export function parsePsaResponse(raw, request, responseId, { extendedAddress } = {}) {
  const lines = vehicleReplyLines(raw, request);
  const payloads = [];
  const capacity = extendedAddress ? 6 : 7;
  let multi;
  for (const line of lines) {
    const compact = line.replace(/\s/g, '');
    const match = /^([0-7][0-9A-F]{2})((?:[0-9A-F]{2}){2,8})$/.exec(compact);
    if (!match) throw new OBDReplyError('invalid', 'The adapter returned a malformed CAN frame.');
    if (match[1] !== responseId) continue;

    const bytes = match[2].match(/../g);
    if (extendedAddress && bytes.shift() !== extendedAddress) continue;
    const [pci, ...data] = bytes.map((byte) => Number.parseInt(byte, 16));
    const kind = pci >> 4;
    const nibble = pci & 0x0f;
    if (kind === 0 && !multi && nibble > 0 && nibble <= data.length) {
      payloads.push(data.slice(0, nibble));
    } else if (kind === 1 && !multi && data.length === capacity) {
      const length = (nibble << 8) | data[0];
      if (length <= capacity) throw new OBDReplyError('invalid', 'The ECU returned an invalid ISO-TP length.');
      multi = { length, next: 1, bytes: data.slice(1) };
    } else if (kind === 2 && multi && nibble === multi.next % 16 &&
        (data.length === capacity || multi.bytes.length + data.length >= multi.length)) {
      multi.bytes.push(...data);
      multi.next++;
      if (multi.bytes.length >= multi.length) {
        payloads.push(multi.bytes.slice(0, multi.length));
        multi = undefined;
      }
    } else {
      throw new OBDReplyError('invalid', 'The ECU returned an unexpected ISO-TP frame or sequence.');
    }
  }
  if (multi) throw new OBDReplyError('invalid', 'The ECU response was incomplete.');

  const service = Number.parseInt(request.slice(0, 2), 16);
  const identifier = request.slice(2).match(/../g)?.map((byte) => Number.parseInt(byte, 16)) || [];
  const echoed = service === 0x19 ? [0x02] : service === 0x31 ? identifier.slice(0, 3) :
    [0x10, 0x11, 0x21, 0x22].includes(service) || request === '14FF00' ? identifier : [];
  const prefix = [service + 0x40, ...echoed];
  const positives = payloads.filter((bytes) => prefix.every((byte, index) => bytes[index] === byte));
  if (positives.length === 1) return { data: positives[0].slice(prefix.length) };
  if (positives.length > 1) throw new OBDReplyError('invalid', 'The ECU returned multiple matching responses.');
  const negative = payloads.find((bytes) => bytes[0] === 0x7f && bytes[1] === service && bytes.length === 3);
  if (negative) return { rejected: negative[2] };
  throw new OBDReplyError('unconfirmed', 'No matching response from the selected ECU.');
}

async function adapterSetting(session, command) {
  if (!replyLines(await session.command(command), command).includes('OK')) {
    const error = new Error('The adapter rejected ' + command + '. PSA diagnostics require configurable CAN headers and flow control.');
    error.command = command;
    throw error;
  }
}

async function withPsaAdapter(session, operation) {
  let primaryError;
  try {
    await prepareOBD(session);
    for (const setting of ['ATTP6', 'ATH1', 'ATS1', 'ATD0', 'ATCFC1', 'ATFCSD300000', 'ATST64']) {
      await adapterSetting(session, setting);
    }
    return await operation();
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await prepareOBD(session);
    } catch (error) {
      session.close?.(error);
      if (!primaryError) throw error;
    }
  }
}

export async function runCanCommandBatch(session, input, onExchange, { allowStateChanges = false } = {}) {
  const commands = [];
  let requestId;
  let responseId;
  let hasVehicleRequest = false;
  let expectedEnd;
  for (const [index, line] of input.split(/\r\n|\n|\r/).entries()) {
    const pastedCommand = line.replace(/[\s\u2060]/g, '').replace(/\\$/, '').toUpperCase();
    const command = pastedCommand === 'ATSP6' ? 'ATTP6' : pastedCommand;
    if (!command) continue;
    const reset = rawResetRequest.test(command);
    const clear = command === dtcServices.UDS.clear;
    const stateChanging = reset || rawRoutineRequest.test(command) || clear;
    if (probeSetting.test(command)) {
      if (hasVehicleRequest) throw new Error('Put adapter settings before vehicle requests (line ' + (index + 1) + ').');
      if (command.startsWith('ATSH')) requestId = command.slice(4);
      if (command.startsWith('ATCRA')) responseId = command.slice(5);
    } else if (readRequest.test(command) || probeSessionCommands.has(command) || (allowStateChanges && stateChanging)) {
      if (!requestId || !responseId) throw new Error('Set AT SH and AT CRA before sending a vehicle request.');
      if (clear && requestId === '7DF') throw new Error('Use a physical ECU request address for fault clearing.');
      if (probeSessionEnd.has(command)) {
        if (expectedEnd) throw new Error('End the current diagnostic session with ' + expectedEnd + ' first.');
        expectedEnd = probeSessionEnd.get(command);
      } else if (probeSessionCommands.has(command)) {
        if (expectedEnd !== command && (expectedEnd || command !== '1001')) {
          throw new Error('Session command ' + command + ' has no matching session start.');
        }
        expectedEnd = undefined;
      } else if (reset) expectedEnd = undefined;
      hasVehicleRequest = true;
    } else {
      const location = ' on line ' + (index + 1) + '. ';
      if (stateChanging) {
        throw new Error('Unsupported read-only command' + location +
          'This request can change ECU state or clear fault data. Review the warning and enable Allow ECU changes for this run.');
      }
      if (/^14(?:[0-9A-F]{2}){2,3}$/.test(command)) {
        throw new Error('Unsupported fault clear' + location + 'The raw panel supports UDS clear-all (14 FF FF FF).');
      }
      throw new Error('Unsupported read-only command on line ' + (index + 1) + '. No commands were sent.');
    }
    commands.push(command);
  }
  if (!commands.length || commands.length > 32) throw new Error('Enter between 1 and 32 commands.');

  await withPsaAdapter(session, async () => {
    async function send(command) {
      let raw;
      try {
        raw = await session.command(command, 4500);
      } catch (error) {
        onExchange(command, error.partialResponse, error.message);
        throw error;
      }
      onExchange(command, raw);
      if (command.startsWith('AT') && !replyLines(raw, command).includes('OK')) {
        throw new Error('The adapter did not accept ' + command + '.');
      }
      if (probeSessionCommands.has(command) || rawResetRequest.test(command) || rawRoutineRequest.test(command)) {
        try {
          checkedData(parsePsaResponse(raw, command, responseId));
        } catch (error) {
          throw new Error('The ECU did not acknowledge ' + command + '. See the raw reply.', { cause: error });
        }
      }
      return raw;
    }

    async function readFaults() {
      const raw = await send(rawFaultRead);
      return decodePsaDtcs(checkedData(parsePsaResponse(raw, rawFaultRead, responseId)), {});
    }

    async function clearFaults(command) {
      try {
        await readFaults();
      } catch (error) {
        throw new Error('Fault clear was not sent. The ECU did not return a valid pre-clear fault list. See the raw reply.', { cause: error });
      }

      let acknowledgementError;
      try {
        const raw = await send(command);
        if (checkedData(parsePsaResponse(raw, command, responseId)).length !== 0) {
          throw new Error('The ECU returned an unexpected clear acknowledgement.');
        }
      } catch (error) {
        acknowledgementError = error;
      }

      try {
        if (!session.closed) await readFaults();
        else throw new Error('The adapter disconnected.');
      } catch (error) {
        const message = acknowledgementError ? 'Fault clear was unconfirmed and the follow-up read failed.' :
          'The ECU acknowledged fault clearing, but the follow-up read failed.';
        throw new Error(message + ' See the raw replies.', { cause: error });
      }
      if (acknowledgementError) {
        throw new Error('Fault clear was unconfirmed. See the raw reply and follow-up fault read.', { cause: acknowledgementError });
      }
    }

    let activeEnd;
    let batchError;
    try {
      for (const command of commands) {
        if (probeSessionEnd.has(command)) activeEnd = probeSessionEnd.get(command);
        if (command === dtcServices.UDS.clear) await clearFaults(command);
        else await send(command);
        if (command === activeEnd || rawResetRequest.test(command)) activeEnd = undefined;
      }
    } catch (error) {
      batchError = error;
      throw error;
    } finally {
      if (activeEnd && !session.closed) {
        try {
          await send(activeEnd);
        } catch (error) {
          if (!batchError) throw error;
        }
      }
    }
  });
}

async function configureTarget(session, model) {
  const { requestId, responseId } = model;
  if (!canId.test(requestId) || !canId.test(responseId)) {
    throw new Error('This ECU route is outside the bundled profile.');
  }
  for (const setting of ['ATSH' + requestId, 'ATCRA' + responseId, 'ATFCSH' + requestId, 'ATFCSM1']) {
    await adapterSetting(session, setting);
  }
}

async function requestRead(session, model, request) {
  if (!readRequest.test(request)) throw new Error('This request is outside the read-only profile.');
  return parsePsaResponse(await session.command(request, 4500), request, model.responseId,
    { extendedAddress: model.extendedAddress });
}

// Session commands are fixed by the bundled protocol/network definition, never caller supplied.
const kwpSessions = {
  HAB: { open: '10C0', close: '1081' },
  IS: { open: '81', close: '82' },
};
export const recordedPsaCommand = Symbol('recorded PSA command');
export const psaScanRouteVersion = 8;

export function psaModelForRoute(model, link) {
  if (model && link?.clearDtcs === false) model = { ...model, clearDtcs: false };
  if (model && link?.kwpSession) model = { ...model, kwpSession: link.kwpSession };
  if (model && link?.requiresIdentification) model = { ...model, requiresIdentification: true };
  if (!model || (!model.identificationOnly && !link?.extendedScanAddress)) return model;
  const faultReadOnIdentificationRoute = link?.faultReadOnIdentificationRoute === true;
  return { ...model, extendedAddress: link?.extendedScanAddress ?? model.extendedAddress, identificationOnly: true,
    faultReadOnIdentificationRoute, readDtcs: Boolean(model.readDtcs && faultReadOnIdentificationRoute), clearDtcs: false };
}

function supportsExtendedSession(model) {
  return model.protocol === 'UDS' && model.services?.includes('10') &&
    Object.hasOwn(model.sessions || {}, '03') && Object.hasOwn(model.sessions || {}, '01');
}

export function psaScanScenarios(model) {
  if (model.identificationOnly) return [{ id: 'variable-default', framing: 'variable', session: 'default' }];
  if (model.protocol === 'UDS') return [
    { id: 'fixed-default', framing: 'fixed', session: 'default' },
    { id: 'variable-default', framing: 'variable', session: 'default' },
    ...(supportsExtendedSession(model)
      ? [{ id: 'variable-extended', framing: 'variable', session: '1003' }] : []),
  ];
  const dialogue = model.protocol === 'KWP-PSA2000' && kwpSessions[model.kwpSession];
  return ['fixed', 'variable'].map(framing => ({
    id: framing + '-kwp', framing, session: dialogue?.open || 'default',
  }));
}

export function psaConnectionLabel(profile) {
  return (profile.framing === 'variable' ? 'Variable DLC' : 'Fixed DLC') + ' · ' +
    (profile.session === 'default' ? 'Default session' : '$' + profile.session) +
    (profile.extendedAddress ? ' · L' + profile.extendedAddress : '');
}

async function withTarget(session, model, operation, profile = model.connectionProfile) {
  if (profile && (!['fixed', 'variable'].includes(profile.framing) ||
      !psaScanScenarios(model).some(item => item.framing === profile.framing && item.session === profile.session))) {
    throw new Error('This ECU has no supported connection profile.');
  }
  await configureTarget(session, model);
  const nextRecorded = session[recordedPsaCommand];
  const kwp = model.protocol === 'KWP-PSA2000';
  const dialogue = kwp ? kwpSessions[model.kwpSession] :
    profile?.session === '1003' ? { open: '1003', close: '1001' } : undefined;
  if (kwp && !dialogue) throw new Error('This KWP ECU has no verified session profile.');
  let opened = false;
  let attempted = false;
  let lastReply = Date.now();
  const exchange = async (command) => {
    const response = parsePsaResponse(await session.command(command, 4500), command, model.responseId);
    if (response.rejected !== undefined) {
      const error = new OBDReplyError('unconfirmed', 'The ECU rejected the session request (NRC $' + hex(response.rejected) + ').');
      error.rejected = response.rejected;
      throw error;
    }
    lastReply = Date.now();
    return response;
  };
  try {
    if (profile) await adapterSetting(session, profile.framing === 'variable' ? 'ATV1' : 'ATV0');
    if (!dialogue) return await operation(session);
    // Older traces may predate KWP session management.
    if (!profile && nextRecorded && readRequest.test(nextRecorded())) return await operation(session);
    attempted = true;
    const response = await exchange(dialogue.open);
    opened = true;
    const keepAlive = kwp ? '3E' : model.services?.includes('3E') ? '3E00' : undefined;
    const active = {
      async command(command, timeout) {
        if (keepAlive && (nextRecorded ? nextRecorded() === keepAlive : Date.now() - lastReply >= 900)) {
          await exchange(keepAlive);
        }
        const raw = await session.command(command, timeout);
        lastReply = Date.now();
        return raw;
      },
    };
    return await operation(active, { request: dialogue.open, data: response.data });
  } finally {
    let cleanupError;
    if (opened || (attempted && !kwp)) {
      // A failed UDS start can still have reached the ECU. Attempt default session too.
      try {
        await exchange(dialogue.close);
      } catch (error) {
        if (opened || !(error instanceof OBDReplyError)) {
          cleanupError = new Error('Could not restore the ECU’s default diagnostic session.', { cause: error });
        }
      }
    }
    try {
      if (profile && !session.closed) await adapterSetting(session, 'ATV0');
    } catch (error) {
      cleanupError ??= error;
    }
    if (cleanupError) {
      session.close?.(cleanupError);
      throw cleanupError;
    }
  }
}

// Preserve the exact request sequence for scans recorded before comparison support.
async function scanPsaOnce(session, variant, models, onResult, {
  shouldStop = () => false, includeFaults = false, project,
} = {}) {
  return withPsaAdapter(session, async () => {
    for (const ecu of variant.ecus) {
      if (shouldStop()) break;
      if (!ecu.models.length) continue;
      const probes = new Map();
      for (const link of ecu.models) {
        const model = models[link.key];
        const signature = [model.protocol, model.kwpSession, model.requestId, model.responseId, model.probe].join('/');
        if (!probes.has(signature)) probes.set(signature, { model, keys: [] });
        probes.get(signature).keys.push(link.key);
      }
      const matched = [];
      const replies = [];
      let rejected;
      let invalid;
      for (const { model, keys } of probes.values()) {
        try {
          await withTarget(session, model, async (active, sessionReply) => {
            if (sessionReply) {
              matched.push(...keys);
              replies.push(sessionReply);
            }
            const response = await requestRead(active, model, model.probe);
            if (response.data?.length) {
              if (!sessionReply) matched.push(...keys);
              replies.push({ request: model.probe, data: response.data, modelKeys: keys });
            } else if (response.rejected !== undefined) {
              rejected = response.rejected;
            } else {
              invalid = true;
            }
          });
        } catch (error) {
          if (!(error instanceof OBDReplyError)) throw error;
          if (error.kind === 'invalid') invalid = true;
          if (error.rejected !== undefined) rejected = error.rejected;
        }
      }
      const result = {
        state: matched.length ? 'detected' : rejected !== undefined ? 'rejected' : invalid ? 'invalid' : 'no-reply',
        modelKeys: matched, replies, rejected,
      };
      if (matched.length) result.identity = correlatePsaIdentity(ecu.models, models, replies, project);
      const confirmedKey = result.identity?.key;
      const model = models[confirmedKey ?? matched[0]];
      if (includeFaults && (confirmedKey || matched.length === 1) && model.readDtcs && !shouldStop()) {
        result.faultModelKey = confirmedKey ?? matched[0];
        try {
          const faults = await withTarget(session, model, active => readTargetDtcs(active, model));
          result.faults = faults.map(({ code }) => code);
          result.faultDetails = faultRows(faults);
        } catch (error) {
          if (!(error instanceof OBDReplyError)) throw error;
          result.faultError = error.message;
        }
      }
      onResult(ecu.id, result);
    }
  });
}

export async function scanPsaEcus(session, variant, models, onResult, {
  shouldStop = () => false, includeFaults = false, project, scanMode = 'variable',
  readFaultsByRoute = !session[recordedPsaCommand],
} = {}) {
  if (scanMode === 'legacy') return scanPsaOnce(session, variant, models, onResult, { shouldStop, includeFaults, project });
  const variableOnly = scanMode === 'variable';
  const stopAfterIdentification = scanMode === 'variable' || scanMode === 'quick';
  let exchangeCount = 0;
  const counted = {
    async command(...args) { exchangeCount++; return session.command(...args); },
    [recordedPsaCommand]: session[recordedPsaCommand],
    close: error => session.close?.(error),
    get closed() { return session.closed; },
  };
  return withPsaAdapter(counted, async () => {
    for (const ecu of variant.ecus) {
      if (shouldStop()) break;
      if (!ecu.models.length) continue;
      const probes = new Map();
      const definitions = Object.fromEntries(ecu.models.map(link => [link.key, psaModelForRoute(models[link.key], link)]));
      for (const { key } of ecu.models) {
        const model = definitions[key];
        const signature = JSON.stringify([model.protocol, model.kwpSession, model.requestId,
          model.responseId, model.probe, model.extendedAddress, model.identificationOnly, psaScanScenarios(model)]);
        if (!probes.has(signature)) probes.set(signature, { model, keys: [] });
        probes.get(signature).keys.push(key);
      }
      const scenarios = [];
      const replies = [];
      const matched = new Set();
      const connectionProfiles = {};
      const identified = new Set();
      let rejected;
      let invalid = false;
      for (const { model, keys } of probes.values()) {
        const plans = psaScanScenarios(model).filter(({ framing }) => !variableOnly || framing === 'variable');
        if (scanMode === 'quick' && plans.length > 1) {
          // Preserve the attempt order for older traces that included a fixed fallback.
          [plans[0], plans[1]] = [plans[1], plans[0]];
        }
        if (model.protocol === 'UDS' && !model.identificationOnly && !supportsExtendedSession(model)) plans.push({
          id: 'variable-extended', framing: 'variable', session: '1003',
          skipReason: 'Extended and default session services are not documented for this model.',
        });
        for (const profile of plans) {
          const { skipReason, ...details } = profile;
          const attempt = { ...details, requestId: model.requestId, responseId: model.responseId,
            request: model.probe, modelKeys: keys, state: 'no-reply', replies: [], exchangeStart: exchangeCount };
          if (model.extendedAddress) attempt.extendedAddress = model.extendedAddress;
          if (skipReason) {
            attempt.state = 'skipped';
            attempt.error = skipReason;
            attempt.exchangeEnd = exchangeCount;
            scenarios.push(attempt);
            continue;
          }
          const accept = (reply, identification = false) => {
            attempt.state = 'detected';
            attempt.replies.push(reply);
            replies.push({ ...reply, scenario: profile.id });
            for (const key of keys) {
              matched.add(key);
              if (!connectionProfiles[key] || (identification && !identified.has(key))) {
                connectionProfiles[key] = { framing: profile.framing, session: profile.session };
              }
              if (identification) identified.add(key);
            }
          };
          try {
            const probeTarget = async (active, sessionReply) => {
              // UDS extended-session acknowledgement alone is not model identification.
              if (sessionReply) {
                if (model.protocol === 'KWP-PSA2000') accept(sessionReply);
                else attempt.replies.push(sessionReply);
              }
              const readProbe = (request) => model.extendedAddress
                ? readExtendedIdentification(active, request, model)
                : requestRead(active, model, request);
              const response = await readProbe(model.probe);
              if (response.data?.length) {
                const reply = { request: model.probe, data: response.data, modelKeys: keys };
                let identity = correlatePsaIdentity(ecu.models, models, [reply], project);
                if (model.identificationOnly) {
                  if (identifiedPsaModelKey(identity) === undefined &&
                      (!model.faultReadOnIdentificationRoute || !identity.references.length || !readFaultsByRoute)) {
                    attempt.replies.push(reply);
                    attempt.state = 'invalid';
                    attempt.error = 'The reply did not match a documented part reference for this vehicle.';
                    return;
                  }
                  attempt.identity = identity;
                }
                accept(reply, !model.identificationOnly || identifiedPsaModelKey(identity) !== undefined);
                const candidate = identifiedPsaModelKey(identity);
                const evidence = ecu.models.find(({ key }) => key === candidate)?.variantEvidence;
                if (identity.confidence === 'ambiguous' && evidence && evidence.request !== model.probe &&
                    readRequest.test(evidence.request)) {
                  const check = { request: evidence.request, state: 'invalid' };
                  attempt.variantCheck = check;
                  try {
                    const extra = await readProbe(evidence.request);
                    if (extra.rejected !== undefined) {
                      check.state = 'rejected';
                      check.rejected = extra.rejected;
                    } else if (extra.data?.length) {
                      accept({ request: evidence.request, data: extra.data, modelKeys: [candidate] });
                      identity = correlatePsaIdentity(ecu.models, models, attempt.replies, project);
                      check.state = identity.confidence === 'high' ? 'matched' : 'unresolved';
                      if (model.identificationOnly) attempt.identity = identity;
                    }
                  } catch (error) {
                    check.error = error.message;
                    if (!(error instanceof OBDReplyError)) {
                      check.state = 'error';
                      throw error;
                    }
                    check.state = error.kind === 'invalid' ? 'invalid' : 'no-reply';
                  }
                }
              }
              else if (response.rejected !== undefined) {
                attempt.rejected = response.rejected;
                if (attempt.state !== 'detected') attempt.state = 'rejected';
              } else if (attempt.state !== 'detected') attempt.state = 'invalid';
            };
            await withTarget(counted, model, (active, sessionReply) => withExtendedAddress(active, model.extendedAddress,
              () => probeTarget(active, sessionReply)), profile);
          } catch (error) {
            attempt.error = error.message;
            if (unsupportedRouteSetting(error, model.extendedAddress)) {
              if (attempt.state !== 'detected') attempt.state = 'unsupported';
            } else if (!(error instanceof OBDReplyError)) {
              if (attempt.state !== 'detected') attempt.state = 'error';
              attempt.exchangeEnd = exchangeCount;
              scenarios.push(attempt);
              // Preserve completed outcomes for an interrupted report before stopping.
              if (!session[recordedPsaCommand] || matched.size || scenarios.length > 1) onResult(ecu.id, buildResult());
              throw error;
            }
            if (error.rejected !== undefined) attempt.rejected = error.rejected;
            if (!['detected', 'unsupported'].includes(attempt.state)) attempt.state = error.rejected !== undefined ? 'rejected' :
              error.kind === 'invalid' ? 'invalid' : 'no-reply';
          }
          attempt.exchangeEnd = exchangeCount;
          if (attempt.rejected !== undefined) rejected = attempt.rejected;
          invalid ||= attempt.state === 'invalid';
          scenarios.push(attempt);
          if (stopAfterIdentification && identified.has(keys[0])) break;
        }
      }
      function buildResult() {
        const result = {
          state: matched.size ? 'detected' : rejected !== undefined ? 'rejected' : invalid ? 'invalid' : 'no-reply',
          modelKeys: [...matched], replies, rejected, scenarios, connectionProfiles,
        };
        if (matched.size) {
          const primary = ecu.models.filter(({ key }) => !definitions[key].identificationOnly);
          const links = primary.some(({ key }) => matched.has(key)) ? primary : ecu.models;
          result.identity = correlatePsaIdentity(links, models, replies, project);
        }
        return result;
      }
      const result = buildResult();
      if (includeFaults && readFaultsByRoute && !shouldStop()) {
        const reads = [];
        for (const module of respondingModules(result)) {
          if (shouldStop()) break;
          const model = psaDtcReadModel(module, result, key => definitions[key], { requireVariant: true });
          if (!model) continue;
          const read = { route: module.route, modelKey: module.modelKey };
          try {
            read.details = faultRows(await withDtcTarget(counted, model));
          } catch (error) {
            read.error = error.message;
            if (!(error instanceof OBDReplyError)) {
              reads.push(read);
              storeScanFaultReads(result, reads);
              onResult(ecu.id, result);
              throw error;
            }
          }
          reads.push(read);
        }
        storeScanFaultReads(result, reads);
      }
      const liveKeys = result.modelKeys.filter(key => !definitions[key].identificationOnly);
      const confirmedKey = liveKeys.includes(result.identity?.key) ? result.identity.key : undefined;
      const key = confirmedKey ?? liveKeys[0];
      const model = definitions[key];
      if (includeFaults && !readFaultsByRoute && (confirmedKey || (liveKeys.length === 1 && !model.requiresIdentification)) &&
          model?.readDtcs && !shouldStop()) {
        result.faultModelKey = key;
        try {
          const faults = await withTarget(counted, model, active => readTargetDtcs(active, model), connectionProfiles[key]);
          result.faults = faults.map(({ code }) => code);
          result.faultDetails = faultRows(faults);
        } catch (error) {
          result.faultError = error.message;
          if (!(error instanceof OBDReplyError)) { onResult(ecu.id, result); throw error; }
        }
      }
      onResult(ecu.id, result);
    }
  });
}

function storeScanFaultReads(result, reads) {
  if (!reads.length) return;
  result.faultReads = reads;
  const successful = reads.filter(read => read.details);
  if (successful.length) {
    result.faultDetails = successful.flatMap(read => read.details);
    result.faults = result.faultDetails.map(({ label }) => label);
  }
  if (reads.length === 1) {
    result.faultModelKey = reads[0].modelKey;
    result.faultError = reads[0].error;
  }
}

function extendedAddressSettings(address) {
  return [['ATTA' + address, 'ATTAF1'], ['ATCEA' + address, 'ATCEA'], ['ATFCSD' + address + '300000', 'ATFCSD300000']];
}

export function psaIdentificationRetryTarget(ecu, result, modelKey) {
  if (result?.state !== 'detected') return;
  const link = ecu?.models.find(({ key }) => key === modelKey);
  if (!link?.variantEvidence) return;
  const attempt = result.scenarios?.find(attempt => {
    const identity = attempt.identity ?? result.identity;
    return attempt.state === 'detected' && attempt.modelKeys?.includes(modelKey) &&
      identity?.confidence === 'ambiguous' && identifiedPsaModelKey(identity) === modelKey;
  });
  if (attempt) return { link, attempt };
}

export async function retryPsaIdentification(session, ecu, models, modelKey, previous, project) {
  const target = psaIdentificationRetryTarget(ecu, previous, modelKey);
  if (!target) throw new Error('This ECU has no supported variant identification retry.');

  let retry;
  await scanPsaEcus(session, { ecus: [{ ...ecu, models: [target.link] }] }, models, (_, result) => { retry = result; },
    { project });
  if (identifiedPsaModelKey(retry?.identity) !== modelKey) return { retry };

  const { requestId, responseId, extendedAddress } = target.attempt;
  const scenarios = previous.scenarios.flatMap(attempt => {
    if (attempt === target.attempt) return retry.scenarios;
    if (attempt.requestId === requestId && attempt.responseId === responseId && attempt.extendedAddress === extendedAddress) return [];
    return [attempt];
  });
  const replies = [...previous.replies.filter(({ modelKeys }) => !modelKeys?.includes(modelKey)), ...retry.replies];
  return { retry, result: { ...previous, scenarios, replies,
    connectionProfiles: { ...previous.connectionProfiles, ...retry.connectionProfiles },
    identity: correlatePsaIdentity(ecu.models, models, replies, project),
  } };
}

function unsupportedRouteSetting(error, address) {
  return error.command === 'ATV1' || (address && extendedAddressSettings(address).some(([command]) => command === error.command));
}

async function readExtendedIdentification(session, request, { responseId, extendedAddress }) {
  return parsePsaResponse(await session.command(request, 4500), request, responseId, { extendedAddress });
}

async function withExtendedAddress(session, extendedAddress, operation) {
  if (!extendedAddress) return operation();
  const restore = [];
  try {
    for (const [command, reset] of extendedAddressSettings(extendedAddress)) {
      await adapterSetting(session, command);
      restore.unshift(reset);
    }
    return await operation();
  } finally {
    if (!session.closed) {
      for (const command of restore) await adapterSetting(session, command);
    }
  }
}

function checkedData(response) {
  if (response.rejected !== undefined) {
    throw new OBDReplyError('unconfirmed', 'The ECU rejected the read (NRC $' + hex(response.rejected) + ').');
  }
  return response.data;
}

export function availablePsaParameters(model, variant) {
  const start = model?.connectionProfile?.session === '1003' ? '1003' :
    model?.protocol === 'KWP-PSA2000' ? kwpSessions[model.kwpSession]?.open : undefined;
  return model?.parameters.filter(({ access, session, alternatives }) => access !== 'write' &&
    (!session || start === session || start === '10' + session) &&
    !alternatives?.some((layout) => layout.access === 'write' &&
      (!variant || !layout.variants?.length || layout.variants.includes(variant)))) || [];
}

export function ecuIdentificationIds(model, variant) {
  const ids = model?.protocol === 'UDS' ? ['F080', 'F0FE'] : ['80', 'FE'];
  return availablePsaParameters(model, variant).filter(parameter => parameter.access !== 'read-write' &&
    parameter.kind !== 'config' && ((parameter.kind === 'identification' && ids.includes(parameter.id)) ||
    parameter.id === model.identification?.request.slice(2) ||
    parameter.fields.some(({ key }) => ['EQUIPMENT_PART_NUMBER', 'HARDWARE_REFERENCE',
      'SOFTWARE_REFERENCE', 'SOFTWARE_EDITION'].includes(key))))
    .map(({ id }) => id);
}

export async function readPsaParameters(session, model, parameterIds, onProgress = () => {}, variant) {
  if (model.identificationOnly) throw new Error('This route is verified for scan identification only.');
  const selected = new Set(parameterIds);
  const parameters = availablePsaParameters(model, variant).filter(({ id }) => selected.has(id));
  if (!parameters.length || parameters.length !== selected.size) {
    throw new Error('Choose read parameters from the selected ECU definition.');
  }
  return withPsaAdapter(session, () => withTarget(session, model, async (active) => {
    const results = [];
    const prefix = model.protocol === 'UDS' ? '22' : '21';
    for (const parameter of parameters) {
      const request = prefix + parameter.id;
      const explanation = { id: parameter.id, request, source: definitionPath(model, parameter) };
      try {
        const bytes = checkedData(await requestRead(active, model, request));
        if (!bytes.length) throw new OBDReplyError('invalid', 'The ECU returned an empty parameter value.');
        const decoded = inspectPsaParameter(parameter, bytes, variant);
        const rows = parameterRows(decoded);
        Object.assign(explanation, {
          response: (prefix === '22' ? '62' : '61') + parameter.id + bytes.map(hex).join(''),
          status: decoded.status, rawDecimal: decoded.rawDecimal,
          fields: decoded.fields.map(({ name, bits, detail }) => ({ label: name, value: 'Bits ' + bits + ' · ' + detail })),
          note: decoded.note ?? (decoded.fields.length ? undefined : 'No fields could be decoded using this definition.'),
        });
        results.push({ parameter, rows, explanation, decoded });
      } catch (error) {
        if (!(error instanceof OBDReplyError)) throw error;
        results.push({ parameter, error: error.message, explanation: { ...explanation, status: 'error', note: error.message } });
      }
      onProgress(results.length, parameters.length);
    }
    return results;
  }));
}

const udsStatuses = [
  'Test failed', 'Failed this cycle', 'Pending', 'Confirmed',
  'Test incomplete since last clear', 'Failed since last clear',
  'Test incomplete this cycle', 'Warning indicator requested',
];

export const faultRows = (faults) => faults.map(({ code, description, status, flags, failing }) => ({
  label: code,
  value: [description, flags?.join(', '), 'Status $' + status].filter(Boolean).join(' · '),
  ...(failing === undefined ? {} : { failing }),
}));

export function decodePsaDtcs(data, descriptions) {
  if (data.length < 1 || (data.length - 1) % 4 !== 0) {
    throw new Error('The ECU returned an incomplete UDS trouble-code list.');
  }
  const faults = [];
  for (let index = 1; index < data.length; index += 4) {
    const [high, low, type, status] = data.slice(index, index + 4);
    const code = decodeDtc(high, low);
    const flags = udsStatuses.filter((_, bit) => (data[0] & status & (1 << bit)) !== 0);
    // Only classify an inactive record as confirmed when the ECU advertises that flag too.
    const failing = data[0] & 1 ? (status & 1 ? true : flags.includes('Confirmed') ? false : undefined) : undefined;
    faults.push({ code: code + '-' + hex(type), description: descriptions[code], status: hex(status), flags,
      ...(failing === undefined ? {} : { failing }) });
  }
  return faults;
}

function decodeKwpDtcs(data, descriptions) {
  if (!data.length || data.length !== 1 + data[0] * 3) {
    throw new Error('The ECU returned an invalid KWP trouble-code count.');
  }
  const faults = [];
  for (let index = 1; index < data.length; index += 3) {
    const [high, low, status] = data.slice(index, index + 3);
    const code = decodeDtc(high, low);
    faults.push({ code, description: descriptions[code], status: hex(status) });
  }
  return faults;
}

function modelDtcServices(model) {
  if (!model.readDtcs || ((model.identificationOnly || model.extendedAddress) &&
      (!model.faultReadOnIdentificationRoute || model.protocol !== 'UDS' || !model.connectionProfile)) ||
      !Object.hasOwn(dtcServices, model.protocol)) {
    throw new Error('This model has no supported DTC read.');
  }
  return dtcServices[model.protocol];
}

export function sharedPsaDtcModel(models) {
  const first = models[0];
  if (!first) return;
  const signature = model => {
    const profile = model?.connectionProfile;
    if (!profile || !model.readDtcs || ((model.identificationOnly || model.extendedAddress) &&
        (!model.faultReadOnIdentificationRoute || model.protocol !== 'UDS')) ||
        !Object.hasOwn(dtcServices, model.protocol) ||
        !psaScanScenarios(model).some(({ framing, session }) =>
          framing === profile.framing && session === profile.session)) return;
    const extendedKeepAlive = profile.session === '1003' && model.services?.includes('3E') === true;
    return JSON.stringify([model.requestId, model.responseId, model.extendedAddress, model.protocol, model.kwpSession,
      profile.framing, profile.session, extendedKeepAlive]);
  };
  const expected = signature(first);
  if (expected && models.every(model => signature(model) === expected)) {
    return { ...first, dtcs: {}, clearDtcs: false };
  }
}

export function psaDtcReadModel({ modelKey, identified, candidates, variant }, result, modelForKey, { requireVariant = false } = {}) {
  const withProfile = key => {
    const model = modelForKey(key);
    return model && { ...model, connectionProfile: result.connectionProfiles?.[key] };
  };
  const model = withProfile(modelKey);
  if (!identified || (model?.requiresIdentification && !variant)) {
    const possible = candidates.map(withProfile);
    if (requireVariant && !variant && possible.some(candidate => candidate?.requiresIdentification)) return;
    return sharedPsaDtcModel(possible);
  }
  return model?.readDtcs && model.connectionProfile ? model : undefined;
}

async function readTargetDtcs(session, model) {
  const { read } = modelDtcServices(model);
  const response = await requestRead(session, model, read);
  const data = checkedData(response);
  const decode = model.protocol === 'UDS' ? decodePsaDtcs : decodeKwpDtcs;
  try {
    return decode(data, model.dtcs);
  } catch (error) {
    throw new OBDReplyError('invalid', error.message);
  }
}

export async function readPsaDtcs(session, model) {
  modelDtcServices(model);
  return withPsaAdapter(session, () => withDtcTarget(session, model));
}

function withDtcTarget(session, model) {
  return withTarget(session, model, active =>
    withExtendedAddress(active, model.extendedAddress, () => readTargetDtcs(active, model)));
}

export async function readPsaDtcBatch(session, models, onProgress) {
  const results = [];
  let interruption;
  try {
    await withPsaAdapter(session, async () => {
      for (const model of models) {
        if (session.closed) throw new Error('The adapter disconnected.');
        try {
          const faults = await withDtcTarget(session, model);
          results.push({ faults });
        } catch (error) {
          results.push({ error: error.message });
          if (session.closed || !(error instanceof OBDReplyError)) throw error;
        } finally {
          onProgress?.(results.length, models.length);
        }
      }
    });
  } catch (error) {
    interruption = error.message;
  }
  return { results, interruption };
}

export async function clearPsaDtcs(session, model) {
  if (!model.clearDtcs || model.identificationOnly || model.extendedAddress) {
    throw new Error('This ECU has no documented DTC clear operation.');
  }
  const { clear } = modelDtcServices(model);
  return withPsaAdapter(session, () => withTarget(session, model, async (active) => {
    await readTargetDtcs(active, model);

    let outcome;
    try {
      const raw = await active.command(clear, 4500);
      const reply = parsePsaResponse(raw, clear, model.responseId);
      if (reply.rejected !== undefined && reply.rejected !== 0x78) {
        outcome = { state: 'rejected', reason: 'NRC $' + hex(reply.rejected) };
      } else {
        outcome = { state: reply.data?.length === 0 ? 'acknowledged' : 'unconfirmed' };
      }
    } catch {
      // The ECU may have received the request even when its acknowledgement was lost.
      outcome = { state: 'unconfirmed' };
    }

    try {
      return { ...outcome, faults: await readTargetDtcs(active, model) };
    } catch {
      return outcome;
    }
  }));
}
