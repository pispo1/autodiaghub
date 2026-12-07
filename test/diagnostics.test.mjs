import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseAdapter, openAdapter } from '../dist/ble.mjs';
import { decodeMode03, readAdapterHealth, readGeneralAdapterDetails, readVehicleHealth, testAdapterCapabilities,
  testVehicleProtocol, verifyAdapterMultiframe } from '../dist/obd.mjs';
import { readGeneralOBD } from '../dist/modes.mjs';
import { traceSession } from '../dist/history.mjs';
import { openSerialAdapter } from '../dist/serial.mjs';

test('capability checks distinguish accepted settings from rejection or missing evidence', async () => {
  const commands = [];
  const rows = [];
  await testAdapterCapabilities({
    async command(command) {
      commands.push(command);
      return { ATV1: '?', ATCRA7E8: 'NO DATA', ATAL: 'ATAL\rOK' }[command] || 'OK';
    },
  }, result => rows.push(result));
  assert.deepEqual(rows.filter(({ command }) => ['ATV1', 'ATCRA7E8', 'ATAL'].includes(command))
    .map(({ command, outcome, reply }) => [command, outcome, reply]),
  [['ATV1', 'Rejected', '?'], ['ATCRA7E8', 'Inconclusive', 'NO DATA'], ['ATAL', 'Accepted', 'OK']]);
  assert.ok(commands.every(command => command.startsWith('AT')));
  assert.equal(commands.at(-1), 'ATTP0');
});

test('multi-frame check verifies the calibration ID reply and restores settings after incomplete data', async () => {
  const commands = [];
  let response = '013\r0: 49 04 01 53 59 4E\r1: 54 48 45 54 49 43 2D\r2: 30 30 30 30 30 31';
  const session = {
    async command(command) {
      commands.push(command);
      return { '0904': response, ATDPN: 'A6', ATDP: 'ISO 15765-4 CAN' }[command] || 'OK';
    },
  };
  assert.deepEqual(await verifyAdapterMultiframe(session), [19]);
  assert.equal(commands.at(-1), 'ATTP0');
  response = '013\r0: 49 04 01 53 59 4E\r1: 54 48 45 54 49 43 2D';
  await assert.rejects(verifyAdapterMultiframe(session), /incomplete CAN reply/);
  assert.equal(commands.at(-1), 'ATTP0');
  response = '49 04 01 53 59 4E';
  await assert.rejects(verifyAdapterMultiframe(session), /No complete numbered/);
});

test('general adapter details interpret both CAN status layouts and retain unavailable replies', async () => {
  for (const [response, expected] of [['T:01 R:02', 'Transmit errors 1 · Receive errors 2 · T:01 R:02'],
    ['T:OFF R:0A F:500', 'Transmit off · Receive errors 10 · CAN signal 500 kHz · T:OFF R:0A F:500']]) {
    const rows = [];
    await readGeneralAdapterDetails({ async command(command) {
      return { 'AT@1': 'OBD INTERFACE', 'AT@2': '?', ATIGN: 'ON', ATCS: response, ATPPS: '00:FF F' }[command];
    } }, row => rows.push(row));
    assert.equal(rows[1].value, 'Unavailable · ?');
    assert.equal(rows[3].value, expected);
  }
});

test('a selected OBD protocol is verified with PID 00 and restored after a mismatch', async () => {
  const commands = [];
  let reported = '5';
  const session = { async command(command) {
    commands.push(command);
    return { '0100': '41 00 BE 3E B8 11', ATDPN: reported, ATDP: 'ISO 14230-4 KWP' }[command] || 'OK';
  } };
  assert.deepEqual((await testVehicleProtocol(session, '5')).replies, ['41 00 BE 3E B8 11']);
  assert.ok(commands.includes('ATM0'));
  assert.ok(commands.indexOf('ATTP5') < commands.indexOf('0100'));
  assert.equal(commands.at(-1), 'ATTP0');
  reported = 'A6';
  await assert.rejects(testVehicleProtocol(session, '5'), /different protocol \(A6\)/);
  assert.equal(commands.at(-1), 'ATTP0');
  const previousLength = commands.length;
  await assert.rejects(testVehicleProtocol(session, 'A'), /standard OBD-II protocol/);
  assert.equal(commands.length, previousLength);
});

test('decodes legacy, CAN, multiline CAN, and empty replies', () => {
  assert.deepEqual(decodeMode03('03\r43 01 33 00 00 00 00', '3'), ['P0133']);
  assert.deepEqual(decodeMode03('SEARCHING...\r43 02 01 33 C1 23\r43010133', '6'), ['P0133', 'U0123']);
  assert.deepEqual(decodeMode03('00A\r0: 43 04 01 71 03 00\r1: 81 23 41 23', '8'),
    ['P0171', 'P0300', 'B0123', 'C0123']);
  assert.deepEqual(decodeMode03('43 00', '6'), []);
  assert.deepEqual(decodeMode03('43 00 00 00 00 00 00', '3'), []);
});

test('rejects no response, negative replies, bad counts and incomplete frames', () => {
  for (const raw of ['NO DATA', '7F 03 11', '43 01', '43 01 00 00', '43 00 01 33',
    '00A\r0: 43 04 01 71 03 00', '00A\r1: 43 04 01 71 03 00', '43 00\rCAN ERROR']) {
    assert.throws(() => decodeMode03(raw, '6'), Error, raw);
  }
});

function mockAdapter(replies, onDisconnect) {
  const uuid = '0000fff0-0000-1000-8000-00805f9b34fb';
  const commands = [];
  const device = new EventTarget();
  const reader = new EventTarget();
  reader.properties = { notify: true };
  reader.startNotifications = async () => {};
  const writer = {
    properties: { write: true },
    async writeValueWithResponse(data) {
      const command = new TextDecoder().decode(data).trim();
      commands.push(command);
      for (const fragment of replies[command] ?? []) {
        reader.value = new DataView(new TextEncoder().encode(fragment).buffer);
        reader.dispatchEvent(new Event('characteristicvaluechanged'));
      }
    },
  };
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    async getPrimaryService(address) {
      assert.equal(address, uuid);
      return { getCharacteristics: async () => [writer, reader] };
    },
    disconnect() {
      this.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
  };
  const bluetooth = {
    async requestDevice({ optionalServices }) {
      assert.deepEqual(optionalServices, [uuid]);
      return device;
    },
  };
  const session = chooseAdapter(bluetooth, 'FFF0').then((selected) => openAdapter(selected, onDisconnect));
  return { commands, device, session };
}

test('reads health and stored codes through a mock GATT channel with fragmented notifications', async () => {
  const setup = ['ATD', 'ATM0', 'ATE0', 'ATH0', 'ATCAF1', 'ATTP0'];
  const settings = Object.fromEntries(setup.map((command) => [command, ['OK\r>']]));
  const mock = mockAdapter({
    ...settings,
    ATI: ['ATI\rELM', '327 v1.5\r', '>'],
    ATRV: ['ATRV\r12.6V\r>'],
    '0100': ['SEARCHING...\r41 00 80 10 00 01\r41 00 08 00 00 00\r>'],
    '03': ['SEARCHING...\r43 01 ', '01 33\r>'],
    ATDPN: ['A6\r>'],
    ATDP: ['AUTO, ISO 15765-4 (CAN 11/500)\r>'],
  });
  const session = await mock.session;
  try {
    assert.deepEqual(await readAdapterHealth(session), {
      version: '1.5', identification: 'ELM327 V1.5', voltage: '12.6 V',
    });
    assert.deepEqual(await readVehicleHealth(session), {
      protocol: { number: '6', code: 'A6', description: 'AUTO, ISO 15765-4 (CAN 11/500)' },
      replies: ['41 00 80 10 00 01', '41 00 08 00 00 00'],
    });
    assert.deepEqual(await readGeneralOBD(session, { modeId: '03' }), {
      codes: ['P0133'], protocol: 'AUTO, ISO 15765-4 (CAN 11/500)',
    });
    assert.deepEqual(mock.commands, ['ATI', 'ATRV', ...setup, '0100', 'ATDPN', 'ATDP',
      ...setup, '03', 'ATDPN', 'ATDP']);
  } finally {
    session.close();
  }
});

test('automatically selects the iCar Pro 2S command and response pair with extra BLE characteristics', async (t) => {
  const serviceUuid = '000018f0-0000-1000-8000-00805f9b34fb';
  const reader = new EventTarget();
  reader.uuid = '00002af0-0000-1000-8000-00805f9b34fb';
  reader.properties = { notify: true };
  reader.startNotifications = async () => {};
  const commands = [];
  const replies = { ATI: 'ELM327 v2.3\r>', ATRV: '12.6V\r>' };
  const writer = {
    uuid: '00002af1-0000-1000-8000-00805f9b34fb',
    properties: { read: true, write: true },
    async writeValueWithResponse(data) {
      const command = new TextDecoder().decode(data).trim();
      commands.push(command);
      assert.ok(Object.hasOwn(replies, command));
      reader.value = new DataView(new TextEncoder().encode(replies[command]).buffer);
      reader.dispatchEvent(new Event('characteristicvaluechanged'));
    },
  };
  const device = new EventTarget();
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    async getPrimaryService(uuid) {
      if (uuid !== serviceUuid) throw new DOMException('Service not found', 'NotFoundError');
      const extra = { uuid: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', properties: { write: true, notify: true } };
      return { getCharacteristics: async () => [extra, reader, writer] };
    },
    disconnect() { this.connected = false; },
  };
  const selected = await chooseAdapter({
    async requestDevice({ optionalServices }) {
      assert.ok(optionalServices.includes(serviceUuid));
      return device;
    },
  });
  const session = await openAdapter(selected);
  t.after(() => session.close());
  assert.deepEqual(await readAdapterHealth(session), {
    version: '2.3', identification: 'ELM327 V2.3', voltage: '12.6 V',
  });
  assert.deepEqual(commands, ['ATI', 'ATRV']);
});

test('shows reported values and keeps a test acknowledgement separate from a firmware version', async () => {
  const replies = { ATI: 'ATI\rTEST OK', ATRV: 'ATRV\rOK\r12,8 v' };
  const adapter = { async command(command) { return replies[command]; } };
  assert.deepEqual(await readAdapterHealth(adapter), { version: null, identification: 'TEST OK', voltage: '12.8 V' });
  replies.ATI = 'ATI\rOK\rSTN1110 v4.2.3';
  replies.ATRV = 'TEST OK';
  assert.deepEqual(await readAdapterHealth(adapter), {
    version: '4.2.3', identification: 'STN1110 V4.2.3', voltage: null,
  });
});

test('reports an unconfirmed or invalid vehicle connection reply instead of a success', async () => {
  const reply = { '0100': 'NO DATA', ATDPN: 'A6', ATDP: 'TEST OK' };
  const adapter = { async command(command) { return reply[command] ?? 'OK'; } };
  await assert.rejects(readVehicleHealth(adapter), { kind: 'unconfirmed' });
  reply['0100'] = '41 01 00 00 00 00';
  await assert.rejects(readVehicleHealth(adapter), /invalid PID/);
  reply['0100'] = '41 00 00 00 00 00';
  assert.deepEqual(await readVehicleHealth(adapter), {
    protocol: { number: '6', code: 'A6', description: 'Protocol A6' },
    replies: ['41 00 00 00 00 00'],
  });
});

test('rejects an in-flight command on disconnection and after a timeout', async () => {
  const dropped = mockAdapter({}, (_session, error) => assert.match(error.message, /disconnected/));
  const droppedSession = await dropped.session;
  const pending = assert.rejects(droppedSession.command('ATI'), /disconnected/);
  dropped.device.gatt.disconnect();
  await pending;

  const timedOut = mockAdapter({ ATI: ['ELM327'] }, (_session, error) => assert.match(error.message, /did not finish/));
  const timedOutSession = traceSession(await timedOut.session, { timestamped: true });
  await assert.rejects(timedOutSession.command('ATI', 5), /did not finish/);
  assert.equal(timedOutSession.exchanges[0].partialResponse, 'ELM327');
  assert.ok(Date.parse(timedOutSession.exchanges[0].finishedAt) >= Date.parse(timedOutSession.exchanges[0].startedAt));
  assert.equal(timedOut.device.gatt.connected, false);
  await assert.rejects(timedOutSession.command('ATI'), /disconnected/);
});

function mockSerialAdapter(replies, info = {}) {
  const port = new EventTarget();
  const commands = [];
  port.getInfo = () => info;
  port.open = async ({ baudRate }) => {
    assert.equal(port.readable, undefined);
    port.baudRate = baudRate;
    let incoming;
    port.readable = new ReadableStream({ start(controller) { incoming = controller; } });
    port.writable = new WritableStream({
      write(bytes) {
        const command = new TextDecoder().decode(bytes);
        assert.ok(command.endsWith('\r'));
        commands.push(command.slice(0, -1));
        for (const reply of replies[command.slice(0, -1)] || []) {
          incoming.enqueue(new TextEncoder().encode(reply));
        }
      },
    });
  };
  port.close = async () => {
    assert.equal(port.readable.locked, false);
    assert.equal(port.writable.locked, false);
    port.readable = port.writable = undefined;
  };
  return { commands, port, serial: { async requestPort() { return port; } } };
}

test('reads health and stored codes through a paired serial port and releases it for reconnecting', async () => {
  const settings = Object.fromEntries(['ATD', 'ATM0', 'ATE0', 'ATH0', 'ATCAF1', 'ATTP0'].map(command => [command, ['OK\r>']]));
  const { serial, port, commands } = mockSerialAdapter({
    ...settings,
    ATI: ['ELM', '327 v1.5\r', '>'],
    ATRV: ['12.6V\r>'],
    '03': ['43 01 ', '01 33\r>'],
    ATDPN: ['A6\r>'],
    ATDP: ['AUTO, ISO 15765-4 (CAN 11/500)\r>'],
  }, { bluetoothServiceClassId: 0x1101 });
  const session = await openSerialAdapter(serial, 38400);
  try {
    assert.match(session.name, /Bluetooth Classic/);
    assert.equal(port.baudRate, 38400);
    assert.equal((await readAdapterHealth(session)).version, '1.5');
    assert.deepEqual((await readGeneralOBD(session, { modeId: '03' })).codes, ['P0133']);
  } finally {
    await session.close();
  }
  assert.equal(port.readable, undefined);
  assert.ok(commands.includes('03'));
  const again = await openSerialAdapter(serial, 115200);
  assert.equal(port.baudRate, 115200);
  await again.close();
});

test('rejects an interrupted serial request with its partial response and releases the port', async () => {
  const { serial, port, commands } = mockSerialAdapter({ ATI: ['ELM327'] }, { usbVendorId: 0x0403 });
  await assert.rejects(openSerialAdapter(serial, NaN), /baud rate/);
  let disconnected;
  const session = await openSerialAdapter(serial, 9600, (_session, error) => { disconnected = error; });
  const pending = assert.rejects(session.command('ATI'), { message: /Serial adapter disconnected/, partialResponse: 'ELM327' });
  await assert.rejects(session.command('ATRV'), /busy/);
  port.dispatchEvent(new Event('disconnect'));
  await pending;
  await session.close();
  assert.equal(port.readable, undefined);
  assert.equal(disconnected.partialResponse, 'ELM327');
  assert.deepEqual(commands, ['ATI']);
});
