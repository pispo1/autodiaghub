import { prepareOBD, replyLines } from './obd.mjs';

export function monitorIds(input) {
  const ids = [...new Set(input.trim().toUpperCase().split(/[\s,]+/).filter(Boolean).map(id => id.replace(/^0X/, '')))].sort();
  if (!ids.length || ids.length > 16) {
    throw new Error('Enter 1 to 16 diagnostic reply IDs, separated by commas.');
  }
  return ids;
}

export function diagnosticMonitorFrame(line, allowedIds) {
  const match = /^([67][0-9A-F]{2})\s+((?:[0-9A-F]{2}\s+){1,7}[0-9A-F]{2})$/i.exec(line);
  if (!match) return;
  const [, id, data] = match.map(part => part.toUpperCase());
  if (!allowedIds.has(id)) return;
  const bytes = data.split(/\s+/);
  const length = Number.parseInt(bytes[0], 16);
  // Accept complete single-frame diagnostic reads. Continuations lack a service byte.
  if (length < 1 || length > 7 || length >= bytes.length) return;
  return { id, data: bytes.slice(1, length + 1).join(' ') };
}

export function monitorCaptureFile(replies) {
  if (!replies.length) return null;
  const timestamp = replies[0].timestamp.replaceAll(':', '-');
  const rows = replies.map(({ timestamp, id, data }) => [timestamp, id, data].join(','));
  return {
    name: 'autodiaghub-can-capture-' + timestamp + '.csv',
    type: 'text/csv;charset=utf-8',
    contents: ['timestamp_utc,can_id,payload_hex', ...rows].join('\r\n') + '\r\n',
  };
}

export async function monitorDiagnosticReplies(commandSession, streamSession, input, { onStart, onFrame }) {
  const ids = monitorIds(input);
  const wanted = new Set(ids);
  const base = Number.parseInt(ids[0], 16);
  const differences = ids.reduce((bits, id) => bits | (base ^ Number.parseInt(id, 16)), 0);
  const mask = 0x7FF ^ differences;
  const hexId = number => number.toString(16).toUpperCase().padStart(3, '0');
  let adapterMessage;
  try {
    for (const command of ['ATD', 'ATM0', 'ATE0', 'ATL0', 'ATCSM1', 'ATTP6', 'ATH1', 'ATS1', 'ATD0', 'ATCAF0', 'ATCFC0',
      'ATCF' + hexId(base & mask), 'ATCM' + hexId(mask)]) {
      if (!replyLines(await commandSession.command(command), command).includes('OK')) {
        throw new Error('The adapter did not accept ' + command + '.');
      }
    }
    const stream = streamSession.monitor(line => {
      if (/^(?:\?|BUFFER FULL|CAN ERROR|BUS ERROR)$/i.test(line)) adapterMessage = line.toUpperCase();
      const frame = diagnosticMonitorFrame(line, wanted);
      if (frame) onFrame(frame);
    });
    onStart(stream.stop);
    await stream.done;
    if (adapterMessage) throw new Error('Monitoring ended · ' + adapterMessage);
  } finally {
    if (!commandSession.closed) {
      try {
        await prepareOBD(commandSession);
      } catch {
        const error = new Error('Could not restore the adapter defaults. Reconnect and try again.');
        commandSession.close(error);
        throw error;
      }
    }
  }
}
