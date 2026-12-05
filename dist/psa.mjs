import { decodeDtc, OBDReplyError, prepareOBD, replyLines, vehicleReplyLines } from './obd.mjs';

import { correlatePsaIdentity, definitionPath, identifiedPsaModelKey, inspectPsaParameter, parameterRows } from './psa-decode.mjs';
export { decodePsaParameter, formatHex } from './psa-decode.mjs';

const canId = /^[1-7][0-9A-F]{2}$/;
const readRequest = /^(?:22[0-9A-F]{4}|21[0-9A-F]{2}|190209|17FF00)$/;
const probeSetting = /^AT(?:TP6|H1|CAF1|CFC1|D0|S1|V[01]|AT[012]|ST[0-9A-F]{2}|(?:SH|CRA|FCSH)[1-7][0-9A-F]{2}|FCSD30[0-9A-F]{4}|FCSM[01])$/;
const probeSessionEnd = new Map([['1003', '1001'], ['10C0', '1081'], ['81', '82']]);
const probeSessionCommands = new Set([...probeSessionEnd.keys(), ...probeSessionEnd.values()]);
const dtcServices = {
  UDS: { read: '190209', clear: '14FFFFFF' },
  'KWP-PSA2000': { read: '17FF00', clear: '14FF00' },
};
const hex = (value) => value.toString(16).toUpperCase().padStart(2, '0');

export function parsePsaResponse(raw, request, responseId, { allowMultiple = false, extendedAddress } = {}) {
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
  const echoed = service === 0x19 ? [0x02] :
    [0x10, 0x21, 0x22].includes(service) || request === '14FF00' ? identifier : [];
  const prefix = [service + 0x40, ...echoed];
  const positives = payloads.filter((bytes) => prefix.every((byte, index) => bytes[index] === byte));
  if (allowMultiple && positives.length) return { payloads: positives.map((bytes) => bytes.slice(prefix.length)) };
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

export async function runCanCommandBatch(session, input, onExchange) {
  const commands = [];
  let requestId;
  let responseId;
  let hasVehicleRequest = false;
  let expectedEnd;
  for (const [index, line] of input.split(/\r\n|\n|\r/).entries()) {
    const command = line.replace(/[ \t]/g, '').toUpperCase();
    if (!command) continue;
    if (probeSetting.test(command)) {
      if (hasVehicleRequest) throw new Error('Put adapter settings before vehicle requests (line ' + (index + 1) + ').');
      if (command.startsWith('ATSH')) requestId = command.slice(4);
      if (command.startsWith('ATCRA')) responseId = command.slice(5);
    } else if (readRequest.test(command) || probeSessionCommands.has(command)) {
      if (!requestId || !responseId) throw new Error('Set AT SH and AT CRA before sending a vehicle request.');
      if (probeSessionEnd.has(command)) {
        if (expectedEnd) throw new Error('End the current diagnostic session with ' + expectedEnd + ' first.');
        expectedEnd = probeSessionEnd.get(command);
      } else if (probeSessionCommands.has(command)) {
        if (expectedEnd !== command && (expectedEnd || command !== '1001')) {
          throw new Error('Session command ' + command + ' has no matching session start.');
        }
        expectedEnd = undefined;
      }
      hasVehicleRequest = true;
    } else {
      throw new Error('Unsupported read-only command on line ' + (index + 1) + '.');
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
      if (probeSessionCommands.has(command)) {
        try {
          checkedData(parsePsaResponse(raw, command, responseId));
        } catch (error) {
          throw new Error('The ECU did not acknowledge ' + command + '. See the raw reply.', { cause: error });
        }
      }
    }

    let activeEnd;
    let batchError;
    try {
      for (const command of commands) {
        if (probeSessionEnd.has(command)) activeEnd = probeSessionEnd.get(command);
        await send(command);
        if (command === activeEnd) activeEnd = undefined;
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
  return parsePsaResponse(await session.command(request, 4500), request, model.responseId);
}

// Session commands are fixed by the bundled protocol/network definition, never caller supplied.
const kwpSessions = {
  HAB: { open: '10C0', close: '1081' },
  IS: { open: '81', close: '82' },
};
export const recordedPsaCommand = Symbol('recorded PSA command');
export const psaScanRouteVersion = 4;

export function psaModelForRoute(model, link) {
  if (!link?.extendedScanAddress) return model;
  return { ...model, extendedAddress: link.extendedScanAddress, identificationOnly: true, readDtcs: false, clearDtcs: false };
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
        try {
          const faults = await withTarget(session, model, active => readTargetDtcs(active, model));
          result.faults = faults.map(({ code }) => code);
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
} = {}) {
  if (scanMode === 'legacy') return scanPsaOnce(session, variant, models, onResult, { shouldStop, includeFaults, project });
  const variableOnly = scanMode === 'variable' || scanMode === 'compare-sessions';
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
            await withTarget(counted, model, async (active, sessionReply) => {
              // UDS extended-session acknowledgement alone is not model identification.
              if (sessionReply) {
                if (model.protocol === 'KWP-PSA2000') accept(sessionReply);
                else attempt.replies.push(sessionReply);
              }
              const response = model.extendedAddress
                ? await readIdentification(active, model.probe, model.responseId, model.extendedAddress)
                : await requestRead(active, model, model.probe);
              if (response.data?.length) {
                const reply = { request: model.probe, data: response.data, modelKeys: keys };
                if (model.identificationOnly) {
                  const identity = correlatePsaIdentity(ecu.models, models, [reply], project);
                  if (identifiedPsaModelKey(identity) === undefined) {
                    attempt.replies.push(reply);
                    attempt.state = 'invalid';
                    attempt.error = 'The reply did not match a documented part reference for this vehicle.';
                    return;
                  }
                  attempt.identity = identity;
                }
                accept(reply, true);
              }
              else if (response.rejected !== undefined) {
                attempt.rejected = response.rejected;
                if (attempt.state !== 'detected') attempt.state = 'rejected';
              } else if (attempt.state !== 'detected') attempt.state = 'invalid';
            }, profile);
          } catch (error) {
            attempt.error = error.message;
            if (unsupportedRouteSetting(error, model.extendedAddress)) {
              attempt.state = 'unsupported';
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
      const liveKeys = result.modelKeys.filter(key => !definitions[key].identificationOnly);
      const confirmedKey = liveKeys.includes(result.identity?.key) ? result.identity.key : undefined;
      const key = confirmedKey ?? liveKeys[0];
      const model = definitions[key];
      if (includeFaults && (confirmedKey || (liveKeys.length === 1 && !model.requiresIdentification)) &&
          model?.readDtcs && !shouldStop()) {
        try {
          const faults = await withTarget(counted, model, active => readTargetDtcs(active, model), connectionProfiles[key]);
          result.faults = faults.map(({ code }) => code);
        } catch (error) {
          result.faultError = error.message;
          if (!(error instanceof OBDReplyError)) { onResult(ecu.id, result); throw error; }
        }
      }
      onResult(ecu.id, result);
    }
  });
}

// Exact B78 Phase 2 models from the DiagBox comparison. Each route is a read-only candidate.
const additionalB78Routes = [
  { names: ['EMF_DGT_LVDS_BD'], requestId: '743', responseId: '643', legacyVersion: 1 },
  { names: ['MOTED_UDS', 'MOTEV_UDS', 'CDPL_UDS_HELLA'], requestId: '730', responseId: '710', legacyVersion: 0 },
  { names: ['PADDGO_INERGY'], requestId: '731', responseId: '711', legacyVersion: 0 },
  // Alternate CAN route published for PADDGO_INERGY in arduino-psa-diag/ECU_LIST.md.
  { names: ['PADDGO_INERGY'], requestId: '6C1', responseId: '601', catalogRequestId: '731', catalogResponseId: '711' },
  { names: ['VCI'], requestId: '6C8', responseId: '628', extendedAddress: '48', legacyVersion: 2 },
];

export function additionalPsaRoutes(variant, models, project, recordedVersion) {
  if (project !== 'B78' || variant?.id !== 'phase2' || variant.architecture !== 'AEE2010.ev') return [];
  const links = variant.ecus.flatMap(({ models: live, referenceModels = [] }) =>
    [...referenceModels, ...live.filter(link => link.extendedScanAddress || models[link.key].identificationOnly)]);
  return additionalB78Routes.flatMap(({ names, requestId, responseId, extendedAddress, legacyVersion,
    catalogRequestId = requestId, catalogResponseId = responseId }) => {
    if (legacyVersion !== undefined && !(recordedVersion >= legacyVersion)) return [];
    const candidates = links.filter(({ name, key }) => {
      const model = models[key];
      return names.includes(name) && model?.protocol === 'UDS' && model.probe === '22F080' &&
        model.requestId === catalogRequestId && model.responseId === catalogResponseId;
    });
    return candidates.length === names.length ? [{ candidates, requestId, responseId, extendedAddress }] : [];
  });
}

function extendedAddressSettings(address) {
  return [['ATTA' + address, 'ATTAF1'], ['ATCEA' + address, 'ATCEA'], ['ATFCSD' + address + '300000', 'ATFCSD300000']];
}

function unsupportedRouteSetting(error, address) {
  return error.command === 'ATV1' || (address && extendedAddressSettings(address).some(([command]) => command === error.command));
}

async function readIdentification(session, request, responseId, extendedAddress, { allowMultiple = false } = {}) {
  const restore = [];
  try {
    if (extendedAddress) {
      for (const [command, reset] of extendedAddressSettings(extendedAddress)) {
        await adapterSetting(session, command);
        restore.unshift(reset);
      }
    }
    const raw = await session.command(request, 4500);
    return parsePsaResponse(raw, request, responseId, { allowMultiple, extendedAddress });
  } finally {
    if (!session.closed) {
      for (const command of restore) await adapterSetting(session, command);
    }
  }
}

export async function scanAdditionalPsaRoutes(session, routes, models, project, onResult, shouldStop = () => false) {
  if (!routes.length || shouldStop()) return;
  const request = '22F080';
  return withPsaAdapter(session, async () => {
    for (const { candidates, requestId, responseId, extendedAddress } of routes) {
      if (shouldStop()) break;
      const model = { ...models[candidates[0].key], requestId, responseId };
      const result = { requestId, responseId, request, names: candidates.map(({ name }) => name), state: 'no-reply', matches: [] };
      if (extendedAddress) result.extendedAddress = extendedAddress;
      try {
        await withTarget(session, model, async (active) => {
          const response = await readIdentification(active, request, responseId, extendedAddress, { allowMultiple: true });
          if (response.rejected !== undefined) {
            result.state = 'rejected';
            result.note = 'NRC $' + hex(response.rejected);
            return;
          }
          result.state = 'unmatched';
          for (const data of response.payloads) {
            const identity = correlatePsaIdentity(candidates, models, [{ request, data }], project);
            const matches = identity.confidence === 'high' ? [identity] : identity.matches;
            const references = identity.references || [];
            const keys = new Set(matches.map(({ key }) => key));
            if (keys.size > 1) {
              result.note = 'The identification reply matches more than one candidate.';
              continue;
            }
            if (!keys.size) {
              result.note = references.length ? 'Reference ' + [...new Set(references.map(({ reference }) => reference))].join(', ') +
                ' did not match a B78 candidate.' : 'The reply did not contain a complete part reference.';
              continue;
            }
            const [{ key, reference, variant }] = matches;
            const name = candidates.find((candidate) => candidate.key === key).name;
            if (!result.matches.some((match) => match.name === name && match.reference === reference)) {
              const match = { name, reference };
              if (matches.length === 1) match.variant = variant;
              result.matches.push(match);
            }
          }
          if (result.matches.length) result.state = 'detected';
        }, { framing: 'variable', session: 'default' });
      } catch (error) {
        result.note = error.message;
        if (unsupportedRouteSetting(error, extendedAddress)) result.state = 'unsupported';
        else if (error instanceof OBDReplyError) result.state = error.kind === 'invalid' ? 'invalid' : 'no-reply';
        else {
          result.state = 'error';
          onResult(result);
          throw error;
        }
      }
      onResult(result);
    }
  });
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

export function decodePsaDtcs(data, descriptions) {
  if (data.length < 1 || (data.length - 1) % 4 !== 0) {
    throw new Error('The ECU returned an incomplete UDS trouble-code list.');
  }
  const faults = [];
  for (let index = 1; index < data.length; index += 4) {
    const [high, low, type, status] = data.slice(index, index + 4);
    const code = decodeDtc(high, low);
    const flags = udsStatuses.filter((_, bit) => (data[0] & status & (1 << bit)) !== 0);
    faults.push({ code: code + '-' + hex(type), description: descriptions[code], status: hex(status), flags });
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
  if (!model.readDtcs || !Object.hasOwn(dtcServices, model.protocol)) {
    throw new Error('This model has no supported DTC read.');
  }
  return dtcServices[model.protocol];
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
  return withPsaAdapter(session, () => withTarget(session, model, active => readTargetDtcs(active, model)));
}

export async function clearPsaDtcs(session, model) {
  if (!model.clearDtcs) throw new Error('This ECU has no documented DTC clear operation.');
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
