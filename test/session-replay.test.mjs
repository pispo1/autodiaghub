import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { traceSession } from '../dist/history.mjs';
import { readGeneralOBD } from '../dist/modes.mjs';
import { readPsaParameters, scanPsaEcus } from '../dist/psa.mjs';
import { recoverReplayReading, replayEntries, replayOperationName, replayPreview } from '../dist/session-replay.mjs';

const startedAt = '2026-01-01T10:00:00.000Z';
const catalog = JSON.parse(readFileSync(new URL('../dist/psa/catalog.json', import.meta.url)));
const b78 = catalog.vehicles.find(({ code }) => code === 'B78').variants.find(({ id }) => id === 'phase2');
const beforeGpc = { ...b78, ecus: b78.ecus.map(ecu => ({
  ...ecu, models: ecu.models.filter(({ scanRouteVersion }) => !scanRouteVersion)
    .map(({ extendedScanAddress, ...link }) => link),
})) };
const legacyB78 = { ...beforeGpc, ecus: beforeGpc.ecus.map(ecu => ({
  ...ecu, models: ecu.models.filter(({ key }) => !catalog.models[key].scanRouteVersion),
})) };
const becb = b78.ecus.find(({ id }) => id === 'BECB');
const key = becb.models[0].key;

function fixture(name, replies, context) {
  const session = traceSession({
    async command(command) { return replies[command] ?? (command.startsWith('AT') ? 'OK' : 'NO DATA'); },
  });
  return { session, entry: { name, startedAt, context, exchanges: session.exchanges } };
}

test('recovers unsaved OBD-II results from legacy exchanges without a vehicle session', async () => {
  const { session, entry } = fixture('Reading mode $01', {
    '010C': '41 0C 0F A0\r', ATDPN: 'A6', ATDP: 'ISO 15765-4 CAN',
  });
  await readGeneralOBD(session, { modeId: '01', identifier: '0C' });
  const reading = await recoverReplayReading(entry);
  assert.equal(reading.identifier, '0C');
  assert.deepEqual(reading.rows, [{ label: 'Engine speed', value: '1000 rpm' }]);
  assert.equal(reading.exchanges.find(({ request }) => request === '010C').response, '41 0C 0F A0\r');
  assert.equal(await recoverReplayReading({ ...entry, exchanges: entry.exchanges.slice(0, -1) }), null);
});

test('uses recorded support discovery for an unsaved OBD-II batch', async () => {
  const { session, entry } = fixture('Finding supported identifiers', {
    '0100': '41 00 00 10 00 00', '010C': '41 0C 0F A0', ATDPN: '6', ATDP: 'CAN',
  });
  await readGeneralOBD(session, { modeId: '01', readAll: true });
  const batch = await recoverReplayReading(entry);
  assert.equal(batch.batch, true);
  assert.deepEqual(batch.rows, [{ label: '$0C · Engine speed', value: '1000 rpm' }]);
});

test('recovers documented PSA parameters and completed scan probes from legacy traces', async () => {
  const replies = {
    '10C0': '604 02 50 C0', '1081': '604 02 50 81',
    '21C1': '604 07 61 C1 37 43 00 C9 02', '21D7': '604 07 61 D7 98 14 65 37 80',
  };
  const context = { vehicle: 'B78', variant: 'phase2', ecu: 'BECB', model: key };
  const parameters = fixture('Reading 1 selected parameters', replies, context);
  await readPsaParameters(parameters.session, catalog.models[key], ['C1']);
  const reading = await recoverReplayReading(parameters.entry, catalog, 'Test adapter');
  assert.equal(reading.rows[0].value, '15 °C');
  assert.equal(reading.explanations[0].revision, catalog.revision);
  const scan = fixture('Scanning ECUs', replies, context);
  await scanPsaEcus(scan.session, { ecus: [becb] }, catalog.models, () => {}, { project: 'B78', scanMode: 'legacy' });
  // The legacy scan parser requires the recorded probes to match the selected profile in order.
  assert.equal(await recoverReplayReading(scan.entry, catalog, 'Test adapter'), null);
  const fullScan = fixture('Scanning ECUs', replies, context);
  await scanPsaEcus(fullScan.session, legacyB78, catalog.models, () => {}, { project: 'B78', scanMode: 'legacy' });
  const recoveredScan = await recoverReplayReading(fullScan.entry, catalog, 'Test adapter');
  assert.equal(recoveredScan.outcome, 'complete');
  assert.equal(recoveredScan.ecus.find(({ id }) => id === 'BECB').identity.variant, 'B78_V4');
  const legacy = { ...fullScan.entry, name: 'Scanning ECUs · 0 of 32 checked · 0 responded · 0 identified' };
  assert.equal(replayOperationName(legacy), 'ECU scan');
  const total = legacyB78.ecus.filter(({ models }) => models.length).length;
  assert.match(replayPreview(await recoverReplayReading(legacy, catalog, 'Test adapter'))[0].value,
    new RegExp('^' + total + ' of ' + total + ' ECU groups checked'));
  const end = legacy.exchanges.findIndex(({ request }) => request === '1081') + 1;
  assert.ok(end > 1);
  const interrupted = await recoverReplayReading({ ...legacy, exchanges: legacy.exchanges.slice(0, end) }, catalog, 'Test adapter');
  assert.equal(interrupted.outcome, 'interrupted');
  assert.ok(interrupted.ecus.length < total);
  assert.deepEqual(replayPreview(interrupted).slice(1), [
    { label: 'Detected modules', value: '1' },
    { label: becb.name + ' (BECB)', value: 'ECU responded' },
  ]);
  const beforeKwpSessions = { ...parameters.entry,
    exchanges: parameters.entry.exchanges.filter(({ request }) => request !== '10C0' && request !== '1081') };
  assert.equal((await recoverReplayReading(beforeKwpSessions, catalog, 'Test adapter')).rows[0].value, '15 °C');
});

test('preserves operation boundaries, raw errors, and snapshots stored by newer traces', async () => {
  const snapshot = { modeId: '03', protocol: 'CAN', time: Date.parse(startedAt), codes: [] };
  const exchanges = [{ request: '03', response: '43 00' }, { request: 'ATI', error: 'Disconnected', partialResponse: 'ELM' }];
  const trace = { version: 1, adapter: 'Test adapter', startedAt, exchanges,
    operations: [{ name: 'Reading mode $03', startedAt, firstExchange: 0, exchangeCount: 1, reading: snapshot },
      { name: 'Checking adapter', startedAt, firstExchange: 1 }] };
  const [first, second] = replayEntries(trace);
  assert.deepEqual(await recoverReplayReading(first), { ...snapshot, exchanges: exchanges.slice(0, 1) });
  assert.deepEqual(second.exchanges, exchanges.slice(1));
  assert.equal(await recoverReplayReading(second), null);
  assert.throws(() => replayEntries({ ...trace, operations: [{ ...trace.operations[0], exchangeCount: 3 }] }),
    /invalid operation boundaries/);
});

test('replays a B7 scan recorded before the BPGA selector and expanded routes', async () => {
  const [profile] = catalog.vehicles.find(({ code }) => code === 'B7').variants;
  const previous = { ...profile, ecus: profile.ecus.map(ecu => ({
    ...ecu, models: ecu.id === 'BPGA' ? [{ name: 'BPGA2010', key: 'diag/AEE2010.full/BPGA/BPGA2010' }] :
      ecu.models.filter(({ scanRouteVersion }) => scanRouteVersion !== 8),
  })) };
  const scan = fixture('Scanning ECUs', {}, { vehicle: 'B7', variant: 'all', scanMode: 'variable', scanRouteVersion: 7 });
  await scanPsaEcus(scan.session, previous, catalog.models, () => {}, { project: 'B7' });
  const recovered = await recoverReplayReading(scan.entry, catalog, 'Test adapter');
  assert.equal(recovered.outcome, 'complete');
  assert.equal(recovered.total, 28);
  assert.equal(recovered.ecus.find(({ id }) => id === 'BPGA').scenarios[0].extendedAddress, undefined);
});

test('replays comparison outcomes and parameter reads with a recovered variable extended profile', async () => {
  const model = { protocol: 'UDS', requestId: '75D', responseId: '65D', probe: '22F080',
    services: ['10', '22'], sessions: { '01': 'Default', '03': 'Extended' },
    parameters: [{ id: 'F080', name: 'Identity', length: 1, fields: [] }] };
  const node = { id: 'TEST', name: 'Synthetic ECU', models: [{ key: 'test', name: 'Synthetic' }] };
  const variant = { id: 'test', label: 'Synthetic', scanAvailable: true, ecus: [node] };
  const synthetic = { models: { test: model }, vehicles: [{ code: 'TEST', source: 'cars/TEST.yml', variants: [variant] }] };
  const context = { vehicle: 'TEST', variant: 'test', ecu: 'TEST', model: 'test' };
  const replies = { '22F080': '65D 04 62 F0 80 01', '1003': '65D 02 50 03', '1001': '65D 02 50 01' };
  const scan = fixture('Scanning ECUs', replies, context);
  await scanPsaEcus(scan.session, variant, synthetic.models, () => {}, { scanMode: 'compare' });
  const recovered = await recoverReplayReading(scan.entry, synthetic, 'Synthetic adapter');
  assert.equal(recovered.outcome, 'complete');
  assert.deepEqual(recovered.ecus[0].scenarios.map(s => s.state), ['detected', 'detected', 'detected']);
  const quick = fixture('Scanning ECUs', replies, { ...context, scanMode: 'quick' });
  await scanPsaEcus(quick.session, variant, synthetic.models, () => {}, { scanMode: 'quick' });
  const quickScan = await recoverReplayReading(quick.entry, synthetic, 'Synthetic adapter');
  assert.equal(quickScan.outcome, 'complete');
  assert.equal(quickScan.scanMode, 'quick');
  assert.deepEqual(quickScan.ecus[0].scenarios.map(s => s.id), ['variable-default']);
  const variable = fixture('Scanning ECUs', replies, { ...context, scanMode: 'variable' });
  await scanPsaEcus(variable.session, variant, synthetic.models, () => {});
  const replay = await recoverReplayReading(variable.entry, synthetic, 'Synthetic adapter');
  assert.equal(replay.outcome, 'complete');
  assert.equal(replay.scanMode, 'variable');
  assert.deepEqual(replay.ecus[0].scenarios.map(s => s.id), ['variable-default']);
  const parameters = fixture('Reading 1 selected parameters', replies, context);
  await readPsaParameters(parameters.session, { ...model, connectionProfile: { framing: 'variable', session: '1003' } }, ['F080']);
  const reading = await recoverReplayReading(parameters.entry, synthetic, 'Synthetic adapter');
  assert.equal(reading.modeId, 'PSA');
  assert.equal(reading.rows[0].value, '01');
});
