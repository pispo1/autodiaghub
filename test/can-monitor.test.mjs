import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterSession } from '../dist/adapter-session.mjs';
import { diagnosticMonitorFrame, monitorIds } from '../dist/can-monitor.mjs';

test('passive display accepts selected single-frame reads without padding or security responses', () => {
  const ids = monitorIds('0x68d, 604, 68D');
  assert.deepEqual(ids, ['604', '68D']);
  const allowed = new Set(ids);
  assert.deepEqual(diagnosticMonitorFrame('68D 03 59 02 FF 00 00 00 00', allowed), { id: '68D', data: '59 02 FF' });
  assert.equal(diagnosticMonitorFrame('642 03 59 02 FF', allowed), undefined);
  assert.equal(diagnosticMonitorFrame('68D 03 67 01 AA', allowed), undefined);
  assert.equal(diagnosticMonitorFrame('68D 21 59 02 FF', allowed), undefined);
  assert.equal(diagnosticMonitorFrame('68D 04 59 02 FF', allowed), undefined);
  assert.throws(() => monitorIds('234'), /diagnostic reply IDs/);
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
