import { prepareOBD, replyLines } from './obd.mjs';

export function monitorIds(input) {
  const ids = [...new Set(input.trim().toUpperCase().split(/[\s,]+/).filter(Boolean)
    .map(id => id.replace(/^0X(?=[0-9A-F])/, '').padStart(3, '0')))].sort();
  if (!ids.length || ids.length > 16 || ids.some(id => !/^[0-7][0-9A-F]{2}$/.test(id))) {
    throw new Error('Enter 1 to 16 CAN IDs from 000 to 7FF, separated by commas.');
  }
  return ids;
}

function rawMonitorFrame(line) {
  // Accept compact and spaced adapter output. The frame may have zero data bytes.
  const match = /^([0-7][0-9A-F]{2})\s*(?:(?:FC:\s*)?((?:[0-9A-F]{2}[ \t]*){1,8})|(RTR))?$/i.exec(line);
  if (!match) return;
  const [, id, data, remote] = match;
  if (remote) return { id: id.toUpperCase(), data: '', remote: true };
  return { id: id.toUpperCase(), data: data?.toUpperCase().match(/[0-9A-F]{2}/g).join(' ') ?? '' };
}

export function monitorCaptureFile(frames) {
  if (!frames.length) return null;
  const timestamp = frames[0].timestamp.replaceAll(':', '-');
  const rows = frames.map(({ timestamp, id, data, remote }) => [timestamp, id, data, remote ? 'RTR' : 'data'].join(','));
  return {
    name: 'autodiaghub-can-capture-' + timestamp + '.csv',
    type: 'text/csv;charset=utf-8',
    contents: ['timestamp_utc,can_id,data_hex,frame_type', ...rows].join('\r\n') + '\r\n',
  };
}

function monitorFilter(ids) {
  if (ids === null) return ['ATCF000', 'ATCM000'];
  const base = Number.parseInt(ids[0], 16);
  const differences = ids.reduce((bits, id) => bits | (base ^ Number.parseInt(id, 16)), 0);
  const mask = 0x7FF ^ differences;
  const hexId = number => number.toString(16).toUpperCase().padStart(3, '0');
  return ['ATCF' + hexId(base & mask), 'ATCM' + hexId(mask)];
}

export async function monitorCanBus(commandSession, streamSession, { ids, onStart, onFrame }) {
  const wanted = ids === null ? null : new Set(ids);
  let adapterMessage;
  try {
    for (const command of ['ATD', 'ATM0', 'ATE0', 'ATL0', 'ATCSM1', 'ATTP6', 'ATH1', 'ATS0',
      'ATD0', 'ATCAF0', 'ATCFC0', ...monitorFilter(ids)]) {
      if (!replyLines(await commandSession.command(command), command).includes('OK')) {
        throw new Error('The adapter did not accept ' + command + '.');
      }
    }
    const stream = streamSession.monitor(line => {
      if (/^(?:\?|BUFFER FULL|CAN ERROR|BUS ERROR)$/i.test(line)) adapterMessage = line.toUpperCase();
      const frame = rawMonitorFrame(line);
      if (frame && (wanted === null || wanted.has(frame.id))) onFrame(frame);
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
