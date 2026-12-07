import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterSession } from '../dist/adapter-session.mjs';
import { monitorCanBus, monitorCaptureFile, monitorIds } from '../dist/can-monitor.mjs';

test('selected CAN IDs normalize hexadecimal input and reject invalid IDs', () => {
  assert.deepEqual(monitorIds('0x72, a8, 072, 7ff'), ['072', '0A8', '7FF']);
  assert.throws(() => monitorIds('800'), /000 to 7FF/);
  assert.throws(() => monitorIds('0x'), /000 to 7FF/);
  assert.throws(() => monitorIds('NOPE'), /000 to 7FF/);
});

test('all CAN frames mode clears the ID mask and exports full frames after adapter overflow', async () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const commands = [];
  const frames = [];
  const timestamp = '2026-12-07T12:00:00.000Z';
  const adapter = new AdapterSession({
    name: 'Synthetic adapter',
    async write(bytes) {
      const command = decoder.decode(bytes);
      commands.push(command);
      if (command === 'ATMA\r') {
        adapter.receive(encoder.encode('000\r072aabb\r68D 10 08 62'));
        adapter.receive(encoder.encode(' 12 34 00 00 00\r7FF FC: 30 00 00\r234RTR\r800 FF\rBUFFER FULL\r>'));
      } else {
        adapter.receive(encoder.encode('OK\r>'));
      }
    },
    close() {},
  });
  await assert.rejects(monitorCanBus(adapter, adapter, {
    ids: null,
    onStart() {},
    onFrame(frame) { frames.push({ timestamp, ...frame }); },
  }), /BUFFER FULL/);
  assert.deepEqual(commands.slice(0, -6), [
    'ATD\r', 'ATM0\r', 'ATE0\r', 'ATL0\r', 'ATCSM1\r', 'ATTP6\r', 'ATH1\r', 'ATS0\r',
    'ATD0\r', 'ATCAF0\r', 'ATCFC0\r', 'ATCF000\r', 'ATCM000\r', 'ATMA\r',
  ]);
  assert.deepEqual(commands.slice(-6), ['ATD\r', 'ATM0\r', 'ATE0\r', 'ATH0\r', 'ATCAF1\r', 'ATTP0\r']);
  assert.equal(monitorCaptureFile(frames).contents, [
    'timestamp_utc,can_id,data_hex,frame_type',
    timestamp + ',000,,data',
    timestamp + ',072,AA BB,data',
    timestamp + ',68D,10 08 62 12 34 00 00 00,data',
    timestamp + ',7FF,30 00 00,data',
    timestamp + ',234,,RTR',
    '',
  ].join('\r\n'));
});

test('selected CAN IDs capture complete frames and reject other frames admitted by the hardware mask', async () => {
  const commands = [];
  const frames = [];
  const adapter = {
    async command(command) {
      commands.push(command);
      return 'OK';
    },
    monitor(onLine) {
      onLine('072 10 08 62 12 34 00 00 00');
      onLine('020 AA BB');
      onLine('0A8 03 59 02 FF 00 00 00 00');
      onLine('0A8RTR');
      return { done: Promise.resolve() };
    },
  };
  await monitorCanBus(adapter, adapter, {
    ids: monitorIds('072, 0A8'),
    onStart() {},
    onFrame(frame) { frames.push(frame); },
  });
  assert.deepEqual(commands.slice(11, 13), ['ATCF020', 'ATCM725']);
  assert.deepEqual(frames, [
    { id: '072', data: '10 08 62 12 34 00 00 00' },
    { id: '0A8', data: '03 59 02 FF 00 00 00 00' },
    { id: '0A8', data: '', remote: true },
  ]);
});

test('monitor waits for its exit prompt before accepting ordinary commands again', async () => {
  const encoder = new TextEncoder();
  const commands = [];
  const lines = [];
  const adapter = new AdapterSession({
    name: 'Synthetic adapter',
    async write(bytes) { commands.push(new TextDecoder().decode(bytes)); },
    close() {},
  });
  const stream = adapter.monitor(line => lines.push(line));
  adapter.receive(encoder.encode('68D 03 59'));
  adapter.receive(encoder.encode(' 02 FF\r'));
  await stream.stop();
  await assert.rejects(adapter.command('ATI'), /busy/);
  adapter.receive(encoder.encode('STOPPED\r>'));
  await stream.done;
  assert.deepEqual(lines, ['68D 03 59 02 FF', 'STOPPED']);
  const reply = adapter.command('ATI');
  adapter.receive(encoder.encode('ELM327\r>'));
  assert.equal(await reply, 'ELM327\r');
  assert.deepEqual(commands, ['ATMA\r', ' ', 'ATI\r']);
});
