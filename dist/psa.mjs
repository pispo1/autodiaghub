import { decodeDtc, OBDReplyError, prepareOBD, replyLines, vehicleReplyLines } from './obd.mjs';

import { correlatePsaIdentity, definitionPath, inspectPsaParameter, parameterRows } from './psa-decode.mjs';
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

export function parsePsaResponse(raw, request, responseId) {
  const lines = vehicleReplyLines(raw, request);
  const payloads = [];
  let multi;
  for (const line of lines) {
    const compact = line.replace(/\s/g, '');
    const match = /^([0-7][0-9A-F]{2})((?:[0-9A-F]{2}){2,8})$/.exec(compact);
    if (!match) throw new OBDReplyError('invalid', 'The adapter returned a malformed CAN frame.');
    if (match[1] !== responseId) continue;

    const [pci, ...data] = match[2].match(/../g).map((byte) => Number.parseInt(byte, 16));
    const kind = pci >> 4;
    const nibble = pci & 0x0f;
    if (kind === 0 && !multi && nibble > 0 && nibble <= data.length) {
      payloads.push(data.slice(0, nibble));
    } else if (kind === 1 && !multi && data.length === 7) {
      const length = (nibble << 8) | data[0];
      if (length <= 7) throw new OBDReplyError('invalid', 'The ECU returned an invalid ISO-TP length.');
      multi = { length, next: 1, bytes: data.slice(1) };
    } else if (kind === 2 && multi && nibble === multi.next % 16 &&
        (data.length === 7 || multi.bytes.length + data.length >= multi.length)) {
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
  if (positives.length === 1) return { data: positives[0].slice(prefix.length) };
  if (positives.length > 1) throw new OBDReplyError('invalid', 'The ECU returned multiple matching responses.');
  const negative = payloads.find((bytes) => bytes[0] === 0x7f && bytes[1] === service && bytes.length === 3);
  if (negative) return { rejected: negative[2] };
  throw new OBDReplyError('unconfirmed', 'No matching response from the selected ECU.');
}

async function adapterSetting(session, command) {
  if (!replyLines(await session.command(command), command).includes('OK')) {
    throw new Error('The adapter rejected ' + command + '. PSA diagnostics require configurable CAN headers and flow control.');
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

async function withTarget(session, model, operation) {
  await configureTarget(session, model);
  if (model.protocol !== 'KWP-PSA2000') return operation(session);
  const dialogue = kwpSessions[model.kwpSession];
  if (!dialogue) throw new Error('This KWP ECU has no verified session profile.');
  const nextRecorded = session[recordedPsaCommand];
  // Traces captured before session management may contain the read immediately after routing.
  if (nextRecorded && readRequest.test(nextRecorded())) return operation(session);
  let opened = false;
  let primaryError;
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
    const response = await exchange(dialogue.open);
    opened = true;
    // Keep requests serialized. A keep-alive never races a pending diagnostic reply.
    const active = {
      async command(command, timeout) {
        if (nextRecorded ? nextRecorded() === '3E' : Date.now() - lastReply >= 900) await exchange('3E');
        const raw = await session.command(command, timeout);
        lastReply = Date.now();
        return raw;
      },
    };
    return await operation(active, { request: dialogue.open, data: response.data });
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (opened) {
      try {
        await exchange(dialogue.close);
      } catch (error) {
        throw new Error('Could not restore the ECU’s default diagnostic session.', { cause: primaryError ?? error });
      }
    }
  }
}

export async function scanPsaEcus(session, variant, models, onResult, {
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

function checkedData(response) {
  if (response.rejected !== undefined) {
    throw new OBDReplyError('unconfirmed', 'The ECU rejected the read (NRC $' + hex(response.rejected) + ').');
  }
  return response.data;
}

export function availablePsaParameters(model, variant) {
  const start = model?.protocol === 'KWP-PSA2000' ? kwpSessions[model.kwpSession]?.open : undefined;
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
