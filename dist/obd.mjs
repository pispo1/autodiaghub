const adapterErrors = /^(?:\?|NO DATA|UNABLE TO CONNECT|STOPPED|CAN ERROR|BUS ERROR|BUS BUSY|DATA ERROR|BUFFER FULL|FB ERROR|LV RESET|BUS INIT.*ERROR|<DATA ERROR)$/;

export function replyLines(raw, command) {
  return raw.toUpperCase().split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && line.replace(/\s/g, '') !== command.toUpperCase())
    .map((line) => line.replace(/^(?:SEARCHING\.{3}|BUS INIT:\s*OK)\s*/, '').trim())
    .filter(Boolean);
}

function readValue(raw, command, pattern) {
  const reply = replyLines(raw, command).join(' ');
  return pattern.test(reply) && !adapterErrors.test(reply) && !/^(?:TEST )?OK$/.test(reply) ? reply : null;
}

export async function readAdapterHealth(session) {
  const identity = replyLines(await session.command('ATI'), 'ATI');
  const versionPattern = /(?:V(?:ERSION)?\s*[:=]?\s*|^|\s)(\d+(?:\.\d+)+(?:[A-Z])?)\b/;
  const versionLine = identity.find((line) => versionPattern.test(line));
  const voltageLine = replyLines(await session.command('ATRV'), 'ATRV')
    .find((line) => /^\d+(?:[.,]\d+)?\s*V$/.test(line));
  return {
    version: versionLine?.match(versionPattern)[1] || null,
    identification: versionLine || identity.join(' ') || null,
    voltage: voltageLine ? voltageLine.replace(/\s*V$/, ' V').replace(',', '.') : null,
  };
}

function hexBytes(line) {
  const hex = line.replace(/\s/g, '');
  if (!/^(?:[0-9A-F]{2})+$/.test(hex)) {
    throw new Error('The adapter returned an invalid hexadecimal reply.');
  }
  return hex.match(/../g).map((byte) => Number.parseInt(byte, 16));
}

function canPayloads(lines, onSegmented) {
  const payloads = [];
  let block;
  const finishBlock = () => {
    if (!block) return;
    if (block.bytes.length !== block.length) {
      throw new Error('The adapter returned an incomplete CAN reply.');
    }
    payloads.push(block.bytes);
    if (block.length > 7 && block.next > 1) onSegmented?.(block.bytes);
    block = undefined;
  };

  for (const line of lines) {
    if (/^[0-9A-F]{3}$/.test(line)) {
      finishBlock();
      block = { length: Number.parseInt(line, 16), next: 0, bytes: [] };
      continue;
    }
    const fragment = /^([0-9A-F]):\s*(.+)$/.exec(line);
    if (fragment) {
      if (!block || Number.parseInt(fragment[1], 16) !== block.next % 16) {
        throw new Error('The adapter returned out-of-order CAN fragments.');
      }
      block.bytes.push(...hexBytes(fragment[2]));
      block.next += 1;
    } else {
      finishBlock();
      payloads.push(hexBytes(line));
    }
  }
  finishBlock();
  return payloads;
}

export class OBDReplyError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

export function vehicleReplyLines(raw, command) {
  const lines = replyLines(raw, command);
  if (!lines.length) throw new Error('The adapter returned an empty reply.');
  const busError = lines.find((line) => adapterErrors.test(line));
  if (busError === 'NO DATA') {
    throw new OBDReplyError('unconfirmed', 'No response for this request. Support could not be confirmed.');
  }
  if (busError) throw new Error('Vehicle read failed (' + busError + '). Check the ignition and adapter.');
  return lines;
}

export function responsePayloads(raw, command, protocol) {
  const lines = vehicleReplyLines(raw, command);
  const isCan = /^[6-9]$/.test(protocol);
  if (!isCan && !/^[1-5]$/.test(protocol)) {
    throw new Error('The reported OBD protocol is unavailable or unsupported.');
  }
  const payloads = isCan ? canPayloads(lines) : lines.map(hexBytes);
  const service = Number.parseInt(command.slice(0, 2), 16);
  const responses = [];
  let rejected = false;
  for (const bytes of payloads) {
    if (bytes[0] === 0x7f && bytes[1] === service && bytes.length >= 3) {
      if ([0x11, 0x12, 0x31].includes(bytes[2])) {
        rejected = true;
        continue;
      }
      throw new OBDReplyError('unconfirmed', 'The vehicle rejected the request (NRC $' +
        bytes[2].toString(16).toUpperCase().padStart(2, '0') + ').');
    }
    if (bytes[0] !== service + 0x40) throw new Error('The adapter returned an unexpected service reply.');
    responses.push(bytes);
  }
  if (!responses.length && rejected) {
    throw new OBDReplyError('unsupported', 'The vehicle explicitly rejected this mode or identifier as unsupported.');
  }
  return responses;
}

export function decodeTroubleCodes(raw, protocol, command) {
  const isCan = /^[6-9]$/.test(protocol);
  const payloads = responsePayloads(raw, command, protocol);
  const codes = new Set();
  for (const bytes of payloads) {
    const data = bytes.slice(isCan ? 2 : 1);
    const count = isCan ? bytes[1] : data.length / 2;
    if (!Number.isInteger(count) || data.length < count * 2 ||
        (isCan && data.slice(count * 2).some(Boolean)) || (!isCan && data.length === 0)) {
      throw new Error('The adapter returned an invalid trouble-code reply.');
    }
    for (let index = 0; index < count * 2; index += 2) {
      const high = data[index];
      const low = data[index + 1];
      if (high === 0 && low === 0) {
        if (isCan) throw new Error('The trouble-code count does not match the reply.');
        continue;
      }
      codes.add(decodeDtc(high, low));
    }
  }
  return [...codes];
}

export function decodeDtc(high, low) {
  const family = 'PCBU'[high >> 6];
  const number = (((high & 0x3f) << 8) | low).toString(16).toUpperCase().padStart(4, '0');
  return family + number;
}

export function decodeMode03(raw, protocol) {
  return decodeTroubleCodes(raw, protocol, '03');
}

export async function prepareOBD(session) {
  // These settings control the adapter's serial output, then allow it to detect the vehicle bus.
  for (const command of ['ATD', 'ATM0', 'ATE0', 'ATH0', 'ATCAF1', 'ATTP0']) {
    if (!replyLines(await session.command(command), command).includes('OK')) {
      throw new Error('The adapter did not accept ' + command + '.');
    }
  }
}

const capabilityCommands = [
  ['11-bit CAN at 500 kbit/s', 'ATTP6'],
  ['Variable CAN frame length', 'ATV1'],
  ['CAN transmit header', 'ATSH7E0'],
  ['CAN reply filter', 'ATCRA7E8'],
  ['CAN automatic flow control', 'ATCFC1'],
  ['Flow-control header', 'ATFCSH7E0'],
  ['Flow-control data', 'ATFCSD300000'],
  ['Custom flow-control mode', 'ATFCSM1'],
  ['CAN extended addressing', 'ATCEA01'],
  ['Long messages', 'ATAL'],
];

async function withAdapterDefaults(session, operation) {
  try {
    await prepareOBD(session);
    return await operation();
  } finally {
    if (!session.closed) {
      try {
        await prepareOBD(session);
      } catch {
        const error = new Error('Could not restore the adapter settings. Reconnect and try again.');
        session.close?.(error);
        throw error;
      }
    }
  }
}

export async function testAdapterCapabilities(session, onResult) {
  return withAdapterDefaults(session, async () => {
    let canReady = false;
    for (const [label, command] of capabilityCommands) {
      if (command !== 'ATTP6' && !canReady) {
        onResult({ label, command, outcome: 'Inconclusive', reply: 'CAN protocol setup was not accepted.' });
        continue;
      }
      let raw;
      try {
        raw = await session.command(command);
      } catch (error) {
        onResult({ label, command, outcome: 'Inconclusive', reply: error.message });
        throw error;
      }
      const lines = replyLines(raw, command);
      const outcome = lines.length === 1 && lines[0] === 'OK' ? 'Accepted' :
        lines.includes('?') ? 'Rejected' : 'Inconclusive';
      if (command === 'ATTP6') canReady = outcome === 'Accepted';
      onResult({ label, command, outcome, reply: lines.join(' / ') || 'No reply text' });
    }
  });
}

export async function verifyAdapterMultiframe(session) {
  return withAdapterDefaults(session, async () => {
    const command = '0904';
    const lines = vehicleReplyLines(await session.command(command, 20000), command);
    const { number } = await readProtocol(session);
    if (!/^[6-9]$/.test(number)) {
      throw new Error('The active vehicle protocol is not CAN.');
    }
    const lengths = [];
    canPayloads(lines, bytes => {
      if (bytes[0] === 0x49 && bytes[1] === 0x04) lengths.push(bytes.length);
    });
    if (!lengths.length) throw new Error('No complete numbered multi-frame calibration ID reply.');
    return lengths;
  });
}

export const obdProtocols = [
  ['1', 'SAE J1850 PWM (41.6 kbit/s)'],
  ['2', 'SAE J1850 VPW (10.4 kbit/s)'],
  ['3', 'ISO 9141-2 (5-baud init)'],
  ['4', 'ISO 14230-4 KWP2000 (5-baud init)'],
  ['5', 'ISO 14230-4 KWP2000 (fast init)'],
  ['6', 'ISO 15765-4 CAN (11-bit, 500 kbit/s)'],
  ['7', 'ISO 15765-4 CAN (29-bit, 500 kbit/s)'],
  ['8', 'ISO 15765-4 CAN (11-bit, 250 kbit/s)'],
  ['9', 'ISO 15765-4 CAN (29-bit, 250 kbit/s)'],
];

export async function readGeneralAdapterDetails(session, onResult) {
  for (const [label, command] of [
    ['Device description', 'AT@1'],
    ['Device identifier', 'AT@2'],
    ['Ignition-sense input', 'ATIGN'],
    ['CAN bus status', 'ATCS'],
    ['Programmable-parameter summary', 'ATPPS'],
  ]) {
    const lines = replyLines(await session.command(command), command);
    const raw = lines.join('\n');
    let value = raw;
    if (!raw || lines.some(line => adapterErrors.test(line) || line === 'OK')) {
      value = raw ? 'Unavailable · ' + raw : 'No reply text';
    } else if (command === 'ATCS') {
      const counts = /^T:\s*(OFF|[0-9A-F]{2})\s+R:\s*([0-9A-F]{2})(?:\s+F:\s*(0|<250|250|500))?$/.exec(raw);
      if (counts) {
        const [, tx, rx, signal] = counts;
        const transmit = tx === 'OFF' ? 'Transmit off' : 'Transmit errors ' + Number.parseInt(tx, 16);
        const frequency = signal === '0' ? 'No CAN signal measured' : signal ? 'CAN signal ' + signal + ' kHz' : '';
        value = [transmit, 'Receive errors ' + Number.parseInt(rx, 16), frequency, raw].filter(Boolean).join(' · ');
      }
    }
    onResult({ label: label + ' · ' + command, value });
  }
}

export async function testVehicleProtocol(session, selectedProtocol) {
  if (!obdProtocols.some(([number]) => number === selectedProtocol)) throw new Error('Choose a standard OBD-II protocol.');
  return withAdapterDefaults(session, async () => {
    const command = 'ATTP' + selectedProtocol;
    if (!replyLines(await session.command(command), command).includes('OK')) {
      throw new Error('The adapter did not accept ' + command + '.');
    }
    const report = await readVehiclePid00(session);
    if (report.protocol.number !== selectedProtocol) {
      throw new Error('The adapter reported a different protocol (' + report.protocol.code + ').');
    }
    return report;
  });
}

export async function readProtocol(session) {
  const number = readValue(await session.command('ATDPN'), 'ATDPN', /^A?[1-9]$/);
  if (!number) throw new Error('The reported OBD protocol is unavailable or unsupported.');
  const description = readValue(await session.command('ATDP'), 'ATDP', /[A-Z0-9]/);
  return { number: number.slice(-1), code: number, description: description || 'Protocol ' + number };
}

export async function readVehicleHealth(session) {
  await prepareOBD(session);
  return readVehiclePid00(session);
}

async function readVehiclePid00(session) {
  const raw = await session.command('0100', 20000);
  vehicleReplyLines(raw, '0100');
  const protocol = await readProtocol(session);
  const payloads = responsePayloads(raw, '0100', protocol.number);
  const replies = payloads.map((bytes) => {
    if (bytes.length < 6 || bytes[1] !== 0x00) {
      throw new Error('The adapter returned an invalid PID $00 reply.');
    }
    return bytes.slice(0, 6)
      .map((byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  });
  return { protocol, replies };
}
