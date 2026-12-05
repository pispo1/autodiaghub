import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearSavedReadings, compareScans, deleteReading, hasReusablePsaScans, historyBackupFile, importHistoryBackup,
  latestReusablePsaScan, listReadings, makePsaReading, makePsaScan, makeReading, rawExchangeFile, saveReading, saveReusablePsaScan,
  scanBaselines, scanRows, scanSummary, traceSession, trendFor,
} from '../dist/history.mjs';
import { createSessionTrace, readSessionTrace, saveSessionTrace, sessionTraceFile, sessionTraceKey } from '../dist/session-trace.mjs';

function memoryStorage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: (index) => Array.from(entries.keys())[index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
}

function liveReading(time, value, identifier = '0C', protocol = 'CAN', label = 'Engine speed') {
  return makeReading({ modeId: '01', identifier }, { protocol, rows: [{ label, value }] }, time);
}

test('saves zero-response scans and compares fault lists only when both scans read the same model', () => {
  const storage = memoryStorage();
  const ecu = { id: 'ABS', name: 'ABS/ESP', modelKeys: ['esp'], state: 'detected' };
  const details = { vehicle: 'B78', variant: 'Phase 2', variantId: 'phase2', adapter: 'ELM327', firmware: '1.5',
    time: 100, outcome: 'complete', total: 1, pinPair: '6/14', exchanges: [{ request: '22F0FE', response: 'NO DATA\r' }] };
  const noReply = makePsaScan({ ...details, ecus: [{ ...ecu, state: 'no-reply' }] });
  const withFault = makePsaScan({ ...details, time: 200, pinPair: '3/8', ecus: [{ ...ecu, faults: ['P0562-01'] }] });
  const withNoFault = makePsaScan({ ...details, ecus: [{ ...ecu, faults: [] }] });
  const untested = makePsaScan({ ...details, outcome: 'stopped', ecus: [] });
  saveReading(storage, noReply);
  assert.equal(scanSummary(listReadings(storage)[0]), '1 of 1 checked · 0 responded · 0 confirmed responders');
  const exported = JSON.parse(rawExchangeFile(listReadings(storage)[0]).contents);
  assert.equal(exported.pinPair, '6/14');
  assert.equal(exported.exchanges[0].response, 'NO DATA\r');
  assert.match(compareScans(noReply, withFault)[0].value, /No matching reply → ECU responded/);
  assert.match(compareScans(withFault, withNoFault)[0].value, /Faults absent on follow-up P0562-01/);
  assert.match(compareScans(withFault, untested)[0].value, /ECU responded → Not checked$/);
  assert.deepEqual(compareScans(withFault, { ...withNoFault, ecus: [{ ...ecu }] }), []);
  const { pinPair, ...newDetails } = details;
  const previous = makePsaScan({ ...newDetails, ecus: [] });
  const current = makePsaScan({ ...newDetails, time: 300, ecus: [] });
  assert.ok(current);
  assert.deepEqual(scanBaselines([current, withFault, noReply, previous], current), [previous]);
  assert.deepEqual(scanBaselines([withFault, noReply, previous], withFault), []);
});

test('persists readings separately, reloads newest first, and deletes only the chosen reading', () => {
  const storage = memoryStorage();
  storage.setItem('unrelated', 'keep');
  const first = liveReading(100, '1100 rpm');
  const second = makeReading({ modeId: '03' }, { protocol: 'CAN', codes: [] }, 200);
  const firstKey = saveReading(storage, first);
  const secondKey = saveReading(storage, second);
  storage.setItem('autodiaghub:reading:v1:corrupt', '{');
  assert.deepEqual(listReadings(storage), [{ ...second, key: secondKey }, { ...first, key: firstKey }]);
  deleteReading(storage, firstKey);
  deleteReading(storage, 'unrelated');
  assert.deepEqual(listReadings(storage), [{ ...second, key: secondKey }]);
  assert.equal(storage.getItem('unrelated'), 'keep');
});

test('clears saved history across all modes, including unreadable records, and preserves other stored data', () => {
  const storage = memoryStorage();
  saveReading(storage, liveReading(10, '1100 rpm'));
  storage.setItem(sessionTraceKey, '{}');
  saveReading(storage, makePsaReading({
    vehicle: 'B78', variant: 'Phase 2', ecu: 'BECB', model: 'BECB_GEN2', protocol: 'KWP-PSA2000',
  }, [{ label: 'Battery temperature', value: '15 °C' }], 20));
  storage.setItem('autodiaghub:reading:v1:corrupt', '{');
  saveReading(storage, makePsaScan({
    vehicle: 'B78', variant: 'Phase 2', variantId: 'phase2', adapter: 'Test adapter', firmware: '1.0',
    time: 30, outcome: 'stopped', total: 1, ecus: [],
  }));
  storage.setItem('other-setting', 'keep');
  assert.equal(listReadings(storage).length, 3);

  clearSavedReadings(storage);
  assert.deepEqual(listReadings(storage), []);
  assert.equal(historyBackupFile(storage), null);
  assert.equal(storage.length, 2);
  assert.equal(storage.getItem(sessionTraceKey), '{}');
  assert.equal(storage.getItem('other-setting'), 'keep');
});

test('remembers only responders from the newest completed scan of each vehicle profile', () => {
  const storage = memoryStorage();
  const makeScan = (variantId, time, outcome = 'complete') => makePsaScan({
    vehicle: 'B78', variant: variantId, variantId, adapter: 'Test adapter', firmware: '1.0', time, outcome, total: 2,
    ecus: [{ id: 'TEST', name: 'Test ECU', state: 'detected', modelKeys: ['test'], faults: ['P0562-01'] },
      { id: 'OTHER', name: 'Other ECU', state: 'no-reply' }],
  });
  saveReusablePsaScan(storage, makeScan('phase2', 30));
  saveReusablePsaScan(storage, makeScan('phase2', 20));
  saveReusablePsaScan(storage, makeScan('phase2', 40, 'stopped'));
  saveReusablePsaScan(storage, makeScan('phase1', 50));
  assert.equal(hasReusablePsaScans(storage), true);
  assert.deepEqual(latestReusablePsaScan(storage, 'B78', 'phase2'), { time: 30, ids: ['TEST'] });
  assert.deepEqual(latestReusablePsaScan(storage, 'B78', 'phase1'), { time: 50, ids: ['TEST'] });
  assert.equal(latestReusablePsaScan(storage, 'B58', 'phase2'), undefined);
  assert.deepEqual(listReadings(storage), []);
  saveReading(storage, makeScan('phase2', 60));
  assert.deepEqual(latestReusablePsaScan(storage, 'B78', 'phase2'), { time: 60, ids: ['TEST'] });
  clearSavedReadings(storage);
  assert.equal(hasReusablePsaScans(storage), false);
  assert.equal(latestReusablePsaScan(storage, 'B78', 'phase2'), undefined);
});

test('backs up all reading types and merges by saved ID without duplicating or overwriting records', () => {
  const source = memoryStorage();
  const existing = makeReading({ modeId: '03' }, { protocol: 'CAN', codes: [] }, 10);
  const existingKey = saveReading(source, existing);
  saveReading(source, makePsaReading({
    vehicle: 'B78', variant: 'Phase 2', ecu: 'BECB', model: 'BECB_GEN2', protocol: 'KWP-PSA2000',
    exchanges: [{ request: '21C1', response: '61 C1 37 43 00 C9 02\r' }],
  }, [{ label: 'Battery temperature', value: '15 °C' }], 20));
  saveReading(source, makePsaScan({
    vehicle: 'B78', variant: 'Phase 2', variantId: 'phase2', adapter: 'Test adapter', firmware: '1.0',
    time: 30, outcome: 'stopped', total: 1, ecus: [],
  }));
  source.setItem(sessionTraceKey, '{}');
  const backup = historyBackupFile(source, 100);
  assert.match(backup.name, /^autodiaghub-history-.*\.json$/);

  const destination = memoryStorage();
  const localReading = liveReading(40, '1100 rpm');
  const localKey = saveReading(destination, localReading);
  destination.setItem(existingKey, JSON.stringify(existing));
  const imported = importHistoryBackup(destination, backup.contents);
  assert.equal(imported.imported, 2);
  assert.equal(imported.skipped, 1);
  assert.deepEqual(listReadings(destination), [{ ...localReading, key: localKey }, ...listReadings(source)]);
  assert.equal(destination.getItem(sessionTraceKey), null);
  assert.deepEqual(importHistoryBackup(destination, backup.contents), {
    imported: 0, skipped: 3, remaining: 0, firstKey: undefined,
  });
});

test('rejects invalid backups before saving and retries cleanly after storage fills', () => {
  const source = memoryStorage();
  saveReading(source, liveReading(10, '1100 rpm'));
  saveReading(source, liveReading(20, '1200 rpm'));
  const backup = historyBackupFile(source);
  const destination = memoryStorage();
  const invalid = JSON.parse(backup.contents);
  invalid.readings[1].key = sessionTraceKey;
  assert.throws(() => importHistoryBackup(destination, JSON.stringify(invalid)), /invalid saved reading/);
  assert.equal(destination.length, 0);
  assert.throws(() => importHistoryBackup(destination, '{'), /not valid JSON/);
  assert.throws(() => importHistoryBackup(destination, '{"version":2}'), /supported AutoDiagHub history/);
  const save = destination.setItem;
  destination.setItem = (key, value) => {
    if (destination.length) throw new Error('Storage full');
    save(key, value);
  };
  const first = importHistoryBackup(destination, backup.contents);
  assert.deepEqual([first.imported, first.skipped, first.remaining], [1, 0, 1]);
  destination.setItem = save;
  const second = importHistoryBackup(destination, backup.contents);
  assert.deepEqual([second.imported, second.skipped, second.remaining], [1, 1, 0]);
  assert.deepEqual(listReadings(destination), listReadings(source));
});

test('keeps freeze-frame and sensor context and excludes support maps from history', () => {
  const result = { protocol: 'CAN', rows: [{ label: 'Temperature', value: '80 °C' }] };
  const freeze = makeReading({ modeId: '02', identifier: '05', extra: '01' }, result, 100);
  const sensor = makeReading({ modeId: '05', identifier: '01', extra: '04' }, result, 200);
  assert.equal(freeze.extra, '01');
  assert.equal(sensor.extra, '04');
  assert.equal(makeReading({ modeId: '01' }, { protocol: 'CAN', supported: [5] }, 300), null);
  assert.equal(makeReading({ modeId: '04' }, { protocol: 'CAN', codes: [] }, 400), null);
});

test('trends matching single-value live samples in timestamp order', () => {
  const selected = liveReading(300, '2000 rpm');
  const earlier = liveReading(100, '1200 rpm');
  const excluded = [
    liveReading(200, '42 rpm', '0D'),
    liveReading(210, '42 rpm', '0C', 'KWP'),
    liveReading(220, '42 km/h'),
    liveReading(230, '12 AB', '0C', 'CAN', 'Raw PID data'),
    makeReading({ modeId: '02', identifier: '0C', extra: '00' },
      { protocol: 'CAN', rows: [{ label: 'Engine speed', value: '600 rpm' }] }, 240),
  ];
  assert.equal(trendFor([selected, ...excluded], selected), null);
  assert.deepEqual(trendFor([selected, ...excluded, earlier], selected), {
    label: 'Engine speed', unit: 'rpm', points: [{ time: 100, value: 1200 }, { time: 300, value: 2000 }],
  });
});

test('PSA snapshots retain ECU context and decode details alongside existing generic readings', () => {
  const context = { vehicle: 'B78', variant: 'Phase 2', ecu: 'ABS', model: 'ESP90', protocol: 'UDS' };
  const explanations = [{ id: 'D42E', request: '22D42E', response: '62D42E60',
    fields: [{ label: 'Clutch pedal', value: '96 × 0.5 = 48 %' }] }];
  const snapshot = makePsaReading({ ...context, explanations }, [{ label: '$D42E', value: '48 %' }], 300);
  const storage = memoryStorage();
  const generic = liveReading(100, '1200 rpm');
  const genericKey = saveReading(storage, generic);
  const psaKey = saveReading(storage, snapshot);
  assert.deepEqual(listReadings(storage), [{ ...snapshot, key: psaKey }, { ...generic, key: genericKey }]);
  assert.deepEqual(listReadings(storage)[0].explanations, explanations);
  assert.equal(makePsaReading({ ...context, model: '' }, snapshot.rows, 300), null);
  assert.equal(trendFor(listReadings(storage), snapshot), null);
});

test('exports saved batch exchanges without changing raw response text or inventing older exchanges', async () => {
  const raw = '0100\rSEARCHING...\r41 00 80 00 00 00\r';
  const session = traceSession({
    async command(command) {
      if (command === '0100') return raw;
      throw new Error('Adapter timed out.');
    },
  });
  assert.equal(await session.command('0100'), raw);
  await assert.rejects(session.command('0101'), /timed out/);
  const reading = makeReading({ modeId: '01', readAll: true }, {
    protocol: 'CAN', rows: [{ label: '$01', value: 'Adapter timed out.' }], exchanges: session.exchanges,
  }, 300);
  const storage = memoryStorage();
  saveReading(storage, reading);
  const [saved] = listReadings(storage);
  assert.equal(saved.batch, true);
  const file = rawExchangeFile(saved);
  assert.match(file.name, /^autodiaghub-01-.*\.json$/);
  assert.deepEqual(JSON.parse(file.contents), {
    readAt: '1970-01-01T00:00:00.300Z', modeId: '01', protocol: 'CAN', batch: true,
    exchanges: [{ request: '0100', response: raw }, { request: '0101', error: 'Adapter timed out.' }],
  });
  assert.equal(rawExchangeFile(liveReading(100, '1200 rpm')), null);
});

test('exports the latest session independently of saved readings and rejects older checkpoints', async () => {
  const storage = memoryStorage();
  const adapter = traceSession({ async command() { return '41 00 80 00 00 00\r'; } }, { timestamped: true });
  const trace = createSessionTrace('Test adapter', adapter.exchanges);
  assert.equal(sessionTraceFile(trace), null);
  await adapter.command('0100');
  saveSessionTrace(storage, trace);
  const old = { ...trace, id: 'other-tab', startedAt: '2000-01-01T00:00:00.000Z' };
  saveSessionTrace(storage, old);
  const file = sessionTraceFile(readSessionTrace(storage));
  assert.match(file.name, /^autodiaghub-session-.*\.json$/);
  assert.deepEqual(JSON.parse(file.contents), trace);
  assert.equal(trace.exchanges[0].response, '41 00 80 00 00 00\r');
  assert.deepEqual(listReadings(storage), []);
  storage.setItem(sessionTraceKey, '{');
  assert.equal(readSessionTrace(storage), null);
});

test('scan history retains comparison outcomes and profiles through save and export', () => {
  const storage = memoryStorage();
  const scenarios = ['fixed', 'variable'].map(framing => ({
    id: framing + '-default', framing, session: 'default', request: '22F080',
    requestId: '75D', responseId: '65D', state: framing === 'fixed' ? 'no-reply' : 'detected',
  }));
  const scan = makePsaScan({ vehicle: 'SYNTHETIC', variant: 'Test', variantId: 'test',
    adapter: 'Synthetic adapter', firmware: 'test', time: 100, total: 1, outcome: 'complete',
    exchanges: [{ request: '22F080', response: '65D 04 62 F0 80 01' }],
    ecus: [{ id: 'TEST', name: 'Synthetic ECU', state: 'detected', scenarios,
      connectionProfiles: { test: { framing: 'variable', session: 'default' } } }],
  });
  assert.ok(scan);
  saveReading(storage, scan);
  const [saved] = listReadings(storage);
  assert.deepEqual(saved.ecus[0].scenarios, scenarios);
  assert.deepEqual(JSON.parse(rawExchangeFile(saved).contents).ecus[0].connectionProfiles,
    scan.ecus[0].connectionProfiles);
  assert.equal(scanRows(saved).length, 3);
  assert.match(scanRows(saved)[2].label, /Variable DLC/);
  assert.equal(makePsaScan({ ...scan, ecus: [{ ...scan.ecus[0],
    connectionProfiles: { test: { framing: 'variable', session: '1002' } } }] }), null);
});
