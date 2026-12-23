import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  clearPsaDtcs, decodePsaDtcs, decodePsaParameter, ecuIdentificationIds, parsePsaResponse,
  psaModelForRoute, readPsaDtcBatch, readPsaDtcs, readPsaParameters, retryPsaIdentification,
  runCanCommandBatch, scanPsaEcus, sharedPsaDtcModel,
} from '../dist/psa.mjs';
import { diagnosticPinout } from '../dist/psa-view.mjs';

const catalog = JSON.parse(readFileSync(new URL('../dist/psa/catalog.json', import.meta.url)));
const c4 = catalog.vehicles.find(({ code }) => code === 'B7');
const picasso2 = catalog.vehicles.find(({ code }) => code === 'B78');
const phase2 = picasso2.variants.find(({ id }) => id === 'phase2');
const abs = phase2.ecus.find(({ id }) => id === 'ABS');
const esp = catalog.models[abs.models[0].key];
const legacyBsi = catalog.models['diag/AEE2004.full/BSI/BSI'];

// Keep legacy scan assertions for compatibility with existing captures.
function scanOnce(session, variant, models, onResult, options = {}) {
  return scanPsaEcus(session, variant, models, onResult, { ...options, scanMode: 'legacy' });
}

test('connector guidance follows the selected vehicle variant and architecture', () => {
  const picasso1 = catalog.vehicles.find(({ code }) => code === 'B58');
  const { text, source } = diagnosticPinout('B58', picasso1.variants[0]);
  assert.match(text, /pin 3 \(CAN High\).*pin 8 \(CAN Low\)/);
  assert.match(source, /id=94208/);
  assert.match(diagnosticPinout('B78', picasso2.variants[0]).source, /aee2010-full/);
  for (const variant of picasso2.variants) {
    const guidance = diagnosticPinout('B78', variant).text;
    assert.match(guidance, /pin 3 \(CAN-DIAG High\).*pin 8 \(CAN-DIAG Low\)/);
    assert.doesNotMatch(guidance, /two passes|pin 6|pin 14/);
  }
  assert.match(diagnosticPinout('B78', phase2).text, /21 responding diagnostic addresses.*on this pair/);
  assert.match(diagnosticPinout('other', { architecture: 'NEA2020.full' }).text, /pin 6 .*pin 14 /);
  assert.equal(diagnosticPinout('other', { architecture: 'AEE2001.full' }).source, undefined);
});

function adapter(reads) {
  const commands = [];
  let currentHeader;
  return {
    commands,
    async command(command) {
      commands.push(command);
      if (command.startsWith('ATSH')) currentHeader = command.slice(4);
      if (command.startsWith('AT')) return 'OK';
      const reply = reads.get(currentHeader + '/' + command);
      return (Array.isArray(reply) ? reply.shift() : reply) || 'NO DATA';
    },
  };
}

test('raw PSA commands preserve the replies and restore ECU and adapter settings', async () => {
  const session = adapter(new Map([
    ['75D/1003', '65D 02 50 03\r'],
    ['75D/22F080', '65D 04 62 F0 80 01\r'],
    ['75D/1001', '65D 02 50 01\r'],
  ]));
  const exchanges = [];
  const input = ['AT SP 6\\', '\u2060at sh 75d\\', 'AT CRA 65D\\', 'AT V1', '10 03', '22 F0 80'].join('\r\n');
  await runCanCommandBatch(session, input, (...args) => exchanges.push(args));
  assert.deepEqual(exchanges, [
    ['ATTP6', 'OK'], ['ATSH75D', 'OK'], ['ATCRA65D', 'OK'], ['ATV1', 'OK'],
    ['1003', '65D 02 50 03\r'], ['22F080', '65D 04 62 F0 80 01\r'], ['1001', '65D 02 50 01\r'],
  ]);
  assert.deepEqual(session.commands.slice(-7), ['1001', 'ATD', 'ATM0', 'ATE0', 'ATH0', 'ATCAF1', 'ATTP0']);
});

test('raw PSA commands block writes up front and stop when session start is unacknowledged', async () => {
  const session = adapter(new Map());
  const route = 'AT SH 6BC\nAT CRA 69C\n';
  await assert.rejects(runCanCommandBatch(session, route + '81\n21 80\n14 FF 00', () => {}), /Unsupported fault clear on line 5/);
  for (const command of ['31010100', '1101']) {
    await assert.rejects(runCanCommandBatch(session, route + '1003\n' + command, () => {}), /line 4.*Allow ECU changes/);
  }
  assert.deepEqual(session.commands, []);
  const exchanges = [];
  await assert.rejects(runCanCommandBatch(session, route + '81\n21 80', (...args) => exchanges.push(args)),
    /did not acknowledge 81/);
  assert.deepEqual(exchanges.slice(-2), [['81', 'NO DATA'], ['82', 'NO DATA']]);
  assert.equal(session.commands.includes('2180'), false);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('raw ECU routine control and reset require opt-in and stop on an unconfirmed reply', async () => {
  const setup = 'AT SH 75D\nAT CRA 65D\n1003\n';
  const routine = '3101010012345678';
  const batch = setup + routine + '\n1101';
  for (const [reply, acknowledged] of [['65D 04 71 01 01 00', true], ['65D 04 71 01 01 01', false]]) {
    const session = adapter(new Map([
      ['75D/1003', '65D 02 50 03'], ['75D/1001', '65D 02 50 01'],
      ['75D/' + routine, reply], ['75D/1101', '65D 02 51 01'],
    ]));
    const run = (input) => runCanCommandBatch(session, input, () => {}, { allowStateChanges: true });
    if (acknowledged) await run(batch);
    else await assert.rejects(run(batch), /did not acknowledge 31/);
    assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')),
      ['1003', routine, acknowledged ? '1101' : '1001']);
    assert.equal(session.commands.at(-1), 'ATTP0');
  }
});

test('raw UDS fault clearing uses the manual CAN route and brackets a single clear with fault reads', async () => {
  const input = 'AT SH 75D\nAT CRA 65D\n14 FF FF FF';
  const cases = [
    { pre: '65D 03 59 02 FF', ack: '65D 01 54', post: '65D 03 59 02 FF' },
    { pre: '65C 03 59 02 FF', error: /Fault clear was not sent/ },
    { pre: '65D 03 59 02 FF', post: '65D 03 59 02 FF', error: /Fault clear was unconfirmed/ },
    { pre: '65D 03 59 02 FF', ack: '65D 01 54', error: /follow-up read failed/ },
  ];
  for (const { pre, ack, post, error } of cases) {
    const session = adapter(new Map([
      ['75D/1902FF', [pre, post]], ['75D/14FFFFFF', ack],
    ]));
    await assert.rejects(runCanCommandBatch(session, input, () => {}), /line 3.*Allow ECU changes/);
    await assert.rejects(runCanCommandBatch(session, input.replace('75D', '7DF'), () => {},
      { allowStateChanges: true }), /physical ECU request address/);
    assert.deepEqual(session.commands, []);
    const run = runCanCommandBatch(session, input, () => {}, { allowStateChanges: true });
    if (error) await assert.rejects(run, error);
    else await run;
    const vehicleCommands = session.commands.filter(command => !command.startsWith('AT'));
    assert.deepEqual(vehicleCommands, pre.startsWith('65C') ? ['1902FF'] : ['1902FF', '14FFFFFF', '1902FF']);
    assert.equal(session.commands.at(-1), 'ATTP0');
  }
});

test('bundles live scan profiles and their documented ECU routes from a pinned revision', () => {
  assert.match(catalog.revision, /^[a-f0-9]{40}$/);
  assert.equal(catalog.vehicles.filter(({ variants }) => variants.some(({ scanAvailable }) => scanAvailable)).length, 37);
  assert.deepEqual(picasso2.variants.map(({ id }) => id), ['phase1', 'phase1_eco', 'phase2']);
  for (const variant of catalog.vehicles.flatMap(({ variants }) => variants).filter(({ scanAvailable }) => scanAvailable)) {
    assert.ok(variant.ecus.some(({ models }) => models.length), variant.id);
    for (const ecu of variant.ecus) {
      for (const link of ecu.models) {
        const model = psaModelForRoute(catalog.models[link.key], link);
        assert.ok(ecu.modelNames.includes(link.name));
        assert.match(model.probe, /^(22[0-9A-F]{4}|21[0-9A-F]{2})$/);
        assert.ok(model.parameters.every(({ kind, source }) =>
          ['live', 'identification', 'counter', 'other', 'config'].includes(kind) && /^(?:dids|lids)\/.+\.yml$/.test(source)));
        assert.ok(!Object.hasOwn(model, 'security_access'));
        if (link.scanRouteVersion === 7) {
          assert.ok(ecu.networks.length);
          assert.equal(model.clearDtcs, false);
          assert.equal(model.identificationOnly, undefined);
        }
      }
    }
  }
  assert.equal(esp.requestId, '6AD');
  assert.equal(esp.responseId, '68D');
});

test('bundles every pinned PSA-RE vehicle and explains unavailable scans', () => {
  assert.equal(new Set(catalog.vehicles.map(({ source }) => source)).size, 118);
  assert.equal(new Set(catalog.vehicles.map(({ code }) => code)).size, catalog.vehicles.length);
  const variants = catalog.vehicles.flatMap(({ variants }) => variants);
  assert.equal(variants.length, 155);
  assert.equal(variants.filter(({ scanAvailable }) => scanAvailable).length, 60);
  assert.equal(variants.filter(({ scanUnavailableReason }) => scanUnavailableReason === 'no-routes').length, 19);
  assert.equal(variants.filter(({ scanUnavailableReason }) => scanUnavailableReason === 'unsupported-network').length, 76);
  assert.ok(variants.filter(({ scanAvailable }) => !scanAvailable).every(({ ecus }) =>
    ecus.every(({ models }) => models.length === 0)));
  const berlingo = catalog.vehicles.find(({ code }) => code === 'K9');
  assert.ok(berlingo.aliases.includes('Toyota Proace City'));
  assert.ok(berlingo.variants.every(({ ecus }) => ecus.some(({ id, models }) => id === 'BSI' && models.length)));
  assert.equal(catalog.vehicles.find(({ code }) => code === 'P5').variants[0].scanUnavailableReason, 'unsupported-network');
  assert.equal(catalog.vehicles.find(({ code }) => code === 'C5').variants[0].scanUnavailableReason, 'no-routes');
  assert.equal(catalog.vehicles.find(({ code }) => code === 'TPV').variants[0].ecus.length, 0);
});

test('every enabled profile completes a read-only scan of its covered ECU groups with no replies', async () => {
  for (const vehicle of catalog.vehicles) {
    for (const variant of vehicle.variants.filter(({ scanAvailable }) => scanAvailable)) {
      const session = adapter(new Map());
      const checked = [];
      await scanPsaEcus(session, variant, catalog.models, (id, result) => checked.push([id, result.state]),
        { project: vehicle.code });
      assert.deepEqual(checked, variant.ecus.filter(({ models }) => models.length).map(({ id }) => [id, 'no-reply']));
      assert.ok(session.commands.every(command => /^(?:AT.*|21[0-9A-F]{2}|22[0-9A-F]{4}|100[13]|10C0|1081|8[12])$/.test(command)));
      assert.equal(session.commands.at(-1), 'ATTP0');
    }
  }
});

test('bundles B78 Phase 2 extended selectors without changing the earlier profiles', () => {
  const expected = [
    ['BPGA', 'BPGA2010', '731/711', '75'],
    ['CDPL', 'CDPL_UDS_HELLA', '730/710', '70'],
    ['CDPL', 'PLUIE_LUMINOSITE_UDS', '730/710', '70'],
    ['BAAS', 'BAAST', '732/712', '7A'],
    ['ADDGO', 'PADDGO_INERGY', '731/711', '41'],
    ['ESV', 'MOTED_UDS', '730/710', '72'],
    ['ESV', 'MOTEV_UDS', '730/710', '71'],
  ];
  const updated = phase2.ecus.flatMap(ecu => ecu.models.flatMap(({ name, key, extendedScanAddress }) => {
    const model = catalog.models[key];
    return extendedScanAddress ? [[ecu.id, name, model.requestId + '/' + model.responseId, extendedScanAddress]] : [];
  }));
  assert.deepEqual(updated, expected);
  for (const variant of picasso2.variants.filter(({ id }) => id !== 'phase2')) {
    assert.ok(variant.ecus.every(ecu => ecu.models.every(link => !link.extendedScanAddress)));
  }
  const promoted = phase2.ecus.flatMap(ecu => ecu.models.flatMap(({ name, key }) => {
    const model = catalog.models[key];
    return model.identificationOnly ? [[ecu.id, name, model.requestId, model.responseId, model.extendedAddress]] : [];
  }));
  assert.deepEqual(promoted, [
    ['HDC', 'VCI', '6C8', '628', '48'],
    ['EMF', 'EMF_DGT_LVDS_BD', '743', '643', undefined],
  ]);
});

test('reassembles addressed CAN frames and rejects incomplete or wrong-address replies', () => {
  assert.deepEqual(parsePsaResponse('68D 04 62 D4 2E 60 00 00 00', '22D42E', '68D'), { data: [0x60] });
  assert.deepEqual(parsePsaResponse([
    '68D 03 7F 22 78 00 00 00 00',
    '68D 10 09 62 F0 FE 01 02 03',
    '68D 21 04 05 06 00 00 00 00',
  ].join('\r'), '22F0FE', '68D'), { data: [1, 2, 3, 4, 5, 6] });
  assert.throws(() => parsePsaResponse('688 04 62 D4 2E 60', '22D42E', '68D'), { kind: 'unconfirmed' });
  assert.throws(() => parsePsaResponse('68D 10 09 62 F0 FE 01 02 03', '22F0FE', '68D'), { kind: 'invalid' });
  assert.throws(() => parsePsaResponse('68D 10 09 62 F0 FE 01 02 03\r68D 22 04 05 06', '22F0FE', '68D'),
    { kind: 'invalid' });
});

test('scans documented ECUs, shares identical probes, and keeps distinct outcomes', async () => {
  const model = (requestId, responseId) => ({ ...esp, requestId, responseId });
  const models = { a: esp, duplicate: esp, b: model('6A8', '688'), c: model('6B5', '695'),
    d: model('752', '652') };
  const variant = {
    ecus: [
      { id: 'ABS', models: [{ key: 'a' }, { key: 'duplicate' }] },
      { id: 'CMM', models: [{ key: 'b' }] },
      { id: 'DAE', models: [{ key: 'c' }] },
      { id: 'BSI', models: [{ key: 'd' }] },
      { id: 'CATALOG', models: [] },
    ],
  };
  const session = adapter(new Map([
    ['6AD/22F0FE', '68D 04 62 F0 FE 01'],
    ['6A8/22F0FE', '688 03 7F 22 31'],
    ['6B5/22F0FE', '695 10 09 62 F0 FE 01 02 03'],
  ]));
  const results = new Map();
  await scanOnce(session, variant, models, (id, result) => results.set(id, result));
  assert.deepEqual([...results.values()].map(({ state }) => state), ['detected', 'rejected', 'invalid', 'no-reply']);
  assert.deepEqual(results.get('ABS').modelKeys, ['a', 'duplicate']);
  assert.equal(session.commands.filter((command) => command === '22F0FE').length, 4);
  assert.ok(session.commands.includes('ATFCSH6AD'));
  assert.ok(session.commands.includes('ATCRA68D'));
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('reads one documented parameter, keeps raw bytes, and reads only UDS active or confirmed codes', async () => {
  const session = adapter(new Map([
    ['6AD/22D42E', '68D 04 62 D4 2E 60 00'],
    ['6AD/190209', '68D 07 59 02 FF 05 62 01 09'],
  ]));
  const [{ rows, explanation }] = await readPsaParameters(session, esp, ['D42E']);
  assert.equal(rows[0].value, '48 %');
  assert.deepEqual(rows.at(-1), { label: 'Raw data', value: '60' });
  assert.deepEqual([explanation.request, explanation.response], ['22D42E', '62D42E60']);
  assert.match(explanation.fields[0].value, /Bits 1\.7-1\.0 · 0x60 represents 96\. 96 × 0\.5 = 48 %/);
  assert.deepEqual(await readPsaDtcs(session, esp), [
    { code: 'P0562-01', description: 'ESP ECU electrical supply', status: '09', flags: ['Test failed', 'Confirmed'], failing: true },
  ]);
  assert.deepEqual(decodePsaDtcs([0xff], {}), []);
  assert.throws(() => decodePsaDtcs([0xff, 0x01], {}), /incomplete/);
  assert.deepEqual(decodePsaParameter({ length: 2, fields: [] }, [1]), [{ label: 'Raw data', value: '01' }]);
  const sent = [...session.commands];
  await assert.rejects(readPsaParameters(session, esp, ['0000']), /Choose read parameters/);
  await assert.rejects(readPsaDtcs(session, { ...esp, protocol: 'KWP2000' }), /no supported DTC read/);
  assert.deepEqual(session.commands, sent);
  assert.deepEqual(sent.filter((command) => !command.startsWith('AT')), ['22D42E', '190209']);
});

test('identifies a supported ECU from documented identity reads and reports incomplete definitions', async () => {
  const session = adapter(new Map([
    ['6AD/22F080', '68D 10 0F 62 F0 80 12 34 56\r68D 21 78 90 00 03 98 76 54\r68D 22 32 10'],
    ['6AD/22F0FE', '68D 04 62 F0 FE 01'],
  ]));
  const ids = ecuIdentificationIds(esp);
  assert.deepEqual(ids, ['F080', 'F0FE']);
  const [identity, short] = await readPsaParameters(session, esp, ids);
  assert.deepEqual(identity.rows.slice(0, 2), [
    { label: 'Equipment part number', value: '1234567890' },
    { label: 'Name supplier', value: 'BOSCH' },
  ]);
  assert.match(identity.explanation.fields[1].value, /maps to BOSCH/);
  assert.equal(short.explanation.note, 'Expected 24 data bytes. ECU returned 1.');
  assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['22F080', '22F0FE']);
  assert.deepEqual(ecuIdentificationIds(legacyBsi), ['80']);
});

test('optional scan fault reads require a unique model and stopping restores adapter settings', async () => {
  const session = adapter(new Map([
    ['6AD/22F0FE', '68D 04 62 F0 FE 01'],
    ['6AD/190209', '68D 07 59 02 FF 05 62 01 09'],
  ]));
  const variant = { ecus: [
    { id: 'ambiguous', models: [{ key: 'a' }, { key: 'b' }] },
    { id: 'unique', models: [{ key: 'a' }] },
    { id: 'unchecked', models: [{ key: 'a' }] },
  ] };
  const results = new Map();
  await scanOnce(session, variant, { a: esp, b: esp }, (id, result) => results.set(id, result),
    { shouldStop: () => results.size === 2, includeFaults: true });
  assert.equal(results.get('ambiguous').faults, undefined);
  assert.deepEqual(results.get('unique').faults, ['P0562-01']);
  assert.equal(results.has('unchecked'), false);
  assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['22F0FE', '22F0FE', '190209']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('restores general OBD settings if a PSA request is rejected', async () => {
  const session = adapter(new Map([['6AD/190209', '68D 03 7F 19 22']]));
  await assert.rejects(readPsaDtcs(session, esp), /NRC \$22/);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('reads selected parameters once per ID on one route and keeps per-parameter failures', async () => {
  const session = adapter(new Map([
    ['6AD/22D42E', '68D 04 62 D4 2E 60 00'],
    ['6AD/22D43A', '68D 03 7F 22 31'],
  ]));
  const progress = [];
  const results = await readPsaParameters(session, esp, ['D42E', 'D43A', 'D42E'],
    (done, total) => progress.push([done, total]));
  assert.equal(results.find(({ parameter }) => parameter.id === 'D42E').rows[0].value, '48 %');
  assert.match(results.find(({ parameter }) => parameter.id === 'D43A').error, /NRC \$31/);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.equal(session.commands.filter((command) => command === 'ATSH6AD').length, 1);
  assert.equal(session.commands.at(-1), 'ATTP0');
  const [fault] = decodePsaDtcs([0x89, 0x05, 0x62, 0x01, 0x8f], {});
  assert.deepEqual(fault.flags, ['Test failed', 'Confirmed', 'Warning indicator requested']);
  assert.equal(fault.status, '8F');
});

test('reads legacy PSA KWP codes and verifies the addressed ECU after clearing', async () => {
  assert.equal(legacyBsi.clearDtcs, true);
  const session = adapter(new Map([
    ['752/10C0', '652 02 50 C0'],
    ['752/1081', '652 02 50 81'],
    ['752/17FF00', ['652 05 57 01 05 62 09', '652 05 57 01 05 62 09', '652 02 57 00']],
    ['752/14FF00', '652 03 54 FF 00'],
  ]));
  assert.deepEqual(await readPsaDtcs(session, legacyBsi), [
    { code: 'P0562', description: undefined, status: '09' },
  ]);
  assert.deepEqual(await clearPsaDtcs(session, legacyBsi), { state: 'acknowledged', faults: [] });
  assert.deepEqual(session.commands.filter((command) => !command.startsWith('AT')),
    ['10C0', '17FF00', '1081', '10C0', '17FF00', '14FF00', '17FF00', '1081']);
  assert.ok(session.commands.includes('ATCRA652'));
});

test('only classifies failing or confirmed-only faults when the ECU reports the failure flag', () => {
  const records = [0x05, 0x62, 1, 0x09, 0x05, 0x63, 2, 0x08];
  assert.deepEqual(decodePsaDtcs([0x09, ...records], {}).map(({ failing }) => failing), [true, false]);
  assert.deepEqual(decodePsaDtcs([0x08, ...records], {}).map(({ failing }) => failing), [undefined, undefined]);
});

test('batch DTC reads keep empty lists and ECU failures separate and continue to the next target', async () => {
  const missing = { ...esp, requestId: '6A8', responseId: '688' };
  const session = adapter(new Map([
    ['6AD/190209', '68D 03 59 02 FF'],
    ['752/10C0', '652 02 50 C0'], ['752/1081', '652 02 50 81'],
    ['752/17FF00', '652 05 57 01 05 62 09'],
  ]));
  const progress = [];
  const { results, interruption } = await readPsaDtcBatch(session, [esp, missing, legacyBsi],
    (done, total) => progress.push([done, total]));
  assert.equal(interruption, undefined);
  assert.deepEqual(results[0], { faults: [] });
  assert.match(results[1].error, /No response/);
  assert.equal(results[2].faults[0].code, 'P0562');
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
  assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['190209', '190209', '10C0', '17FF00', '1081']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('unconfirmed candidates can share only a verified read route and return codes without model descriptions', async () => {
  const first = { ...esp, connectionProfile: { framing: 'variable', session: 'default' },
    dtcs: { P0562: 'Model-specific description' }, clearDtcs: true };
  const second = { ...first, requiresIdentification: true, dtcs: {} };
  const model = sharedPsaDtcModel([first, second]);
  assert.equal(model.clearDtcs, false);
  const session = adapter(new Map([['6AD/190209', '68D 07 59 02 FF 05 62 01 09']]));
  const [fault] = await readPsaDtcs(session, model);
  assert.equal(fault.code, 'P0562-01');
  assert.equal(fault.description, undefined);
  assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['190209']);
  for (const mismatch of [{ readDtcs: false }, { responseId: '688' }, { identificationOnly: true },
    { connectionProfile: { framing: 'fixed', session: 'default' } }, { connectionProfile: undefined },
    { connectionProfile: { framing: 'variable', session: '1003' } }, { protocol: 'KWP-PSA2000' }]) {
    assert.equal(sharedPsaDtcModel([first, { ...second, ...mismatch }]), undefined);
  }
});

test('batch DTC reads retain completed results and stop when a diagnostic session cannot be restored', async () => {
  const session = adapter(new Map([
    ['6AD/190209', '68D 03 59 02 FF'], ['752/10C0', '652 02 50 C0'], ['752/17FF00', '652 02 57 00'],
  ]));
  const third = { ...esp, requestId: '6A8', responseId: '688' };
  const { results, interruption } = await readPsaDtcBatch(session, [esp, legacyBsi, third]);
  assert.deepEqual(results[0], { faults: [] });
  assert.match(results[1].error, /restore the ECU/);
  assert.match(interruption, /restore the ECU/);
  assert.ok(!session.commands.includes('ATSH6A8'));
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('UDS clear is sent once and verified with a fresh read on the same ECU', async () => {
  assert.equal(esp.clearDtcs, true);
  const session = adapter(new Map([
    ['6AD/190209', ['68D 07 59 02 FF 05 62 01 09', '68D 03 59 02 FF']],
    ['6AD/14FFFFFF', '68D 01 54'],
  ]));
  assert.deepEqual(await clearPsaDtcs(session, esp), { state: 'acknowledged', faults: [] });
  assert.deepEqual(session.commands.filter((command) => !command.startsWith('AT')),
    ['190209', '14FFFFFF', '190209']);
  assert.equal(session.commands.filter((command) => command === 'ATSH6AD').length, 1);
});

test('blocks undocumented or unreachable targets and reports unconfirmed clears without retrying', async () => {
  const unreachable = adapter(new Map());
  await assert.rejects(clearPsaDtcs(unreachable, { ...esp, clearDtcs: false }), /no documented DTC clear/);
  assert.deepEqual(unreachable.commands, []);
  await assert.rejects(clearPsaDtcs(unreachable, esp), { kind: 'unconfirmed' });
  assert.ok(!unreachable.commands.includes('14FFFFFF'));

  const unconfirmed = adapter(new Map([
    ['6AD/190209', ['68D 03 59 02 FF', '68D 03 59 02 FF']],
    ['6AD/14FFFFFF', '688 01 54'],
  ]));
  assert.deepEqual(await clearPsaDtcs(unconfirmed, esp), { state: 'unconfirmed', faults: [] });
  assert.equal(unconfirmed.commands.filter((command) => command === '14FFFFFF').length, 1);

  const refused = adapter(new Map([
    ['6AD/190209', ['68D 03 59 02 FF']],
    ['6AD/14FFFFFF', '68D 03 7F 14 22'],
  ]));
  assert.deepEqual(await clearPsaDtcs(refused, esp), { state: 'rejected', reason: 'NRC $22' });
});


test('KWP scans detect session replies even when identification is unsupported and close before the next ECU', async () => {
  const hab = { ...legacyBsi, probe: '2180' };
  const is = { ...hab, kwpSession: 'IS', requestId: '6B5', responseId: '695' };
  const session = adapter(new Map([
    ['752/10C0', '652 02 50 C0'], ['752/2180', '652 03 7F 21 11'],
    ['752/1081', '652 02 50 81'],
    ['6B5/81', '695 03 C1 01 02'], ['6B5/82', '695 01 C2'],
  ]));
  const results = new Map();
  await scanOnce(session, { ecus: [
    { id: 'cabin', models: [{ key: 'hab' }, { key: 'duplicate' }] },
    { id: 'steering', models: [{ key: 'is' }] },
  ] }, { hab, duplicate: hab, is }, (id, result) => results.set(id, result));
  assert.deepEqual([...results.values()].map(({ state }) => state), ['detected', 'detected']);
  assert.deepEqual(results.get('cabin').modelKeys, ['hab', 'duplicate']);
  assert.deepEqual(results.get('cabin').replies, [{ request: '10C0', data: [] }]);
  assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')),
    ['10C0', '2180', '1081', '81', '2180', '82']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('KWP requires a matching session acknowledgement and never falls back to another network', async () => {
  for (const raw of ['NO DATA', '652 02 50 81', '695 02 50 C0', '652 03 7F 10 22']) {
    const session = adapter(new Map([['752/10C0', raw]]));
    await assert.rejects(readPsaDtcs(session, legacyBsi));
    assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')), ['10C0']);
    assert.equal(session.commands.at(-1), 'ATTP0');
    assert.ok(!session.commands.includes('14FF00'));
  }
  assert.deepEqual(parsePsaResponse('695 03 C1 01 02', '81', '695'), { data: [1, 2] });
  assert.throws(() => parsePsaResponse('652 01 50', '10C0', '652'));
});

test('KWP parameter batches use serialized single-byte keep-alive and close after read errors', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const model = { ...legacyBsi, parameters: [
    { id: '80', name: 'Identity', length: 1, fields: [] },
    { id: '81', name: 'Other', length: 1, fields: [] },
  ] };
  const session = adapter(new Map([
    ['752/10C0', '652 02 50 C0'], ['752/1081', '652 02 50 81'],
    ['752/2180', '652 03 61 80 01'], ['752/3E', '652 01 7E'],
    ['752/2181', '652 03 7F 21 31'],
  ]));
  const results = await readPsaParameters(session, model, ['80', '81'], () => { now += 1000; });
  assert.equal(results[0].rows[0].value, '01');
  assert.match(results[1].error, /NRC/);
  assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')),
    ['10C0', '2180', '3E', '2181', '1081']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('bundled KWP session profiles follow each vehicle network', () => {
  for (const vehicle of catalog.vehicles) for (const variant of vehicle.variants) for (const ecu of variant.ecus) {
    for (const link of ecu.models) {
      const model = psaModelForRoute(catalog.models[link.key], link);
      if (model.protocol === 'KWP-PSA2000') {
        if (link.scanRouteVersion === 8) {
          assert.ok(['IS', 'HAB'].includes(link.kwpSession));
          continue;
        }
        assert.equal(model.kwpSession, ecu.networks.length === 1 && ecu.networks[0] === 'HS' ? 'IS' : 'HAB');
      }
    }
  }
});


test('KWP rejected session is reported as a reply and failed sessions cannot clear DTCs', async () => {
  const session = adapter(new Map([['752/10C0', '652 03 7F 10 22']]));
  let result;
  await scanOnce(session, { ecus: [{ id: 'BSI', models: [{ key: 'bsi' }] }] },
    { bsi: legacyBsi }, (_, response) => { result = response; });
  assert.equal(result.state, 'rejected');
  assert.equal(result.rejected, 0x22);
  await assert.rejects(clearPsaDtcs(session, legacyBsi), /session request/);
  assert.ok(!session.commands.includes('14FF00'));
  assert.ok(!session.commands.includes('17FF00'));
});

test('IS DTC reads open and close communication; failed cabin reads still end the session', async () => {
  const model = { ...legacyBsi, kwpSession: 'IS', requestId: '6B5', responseId: '695' };
  const session = adapter(new Map([
    ['6B5/81', '695 03 C1 01 02'], ['6B5/17FF00', '695 02 57 00'], ['6B5/82', '695 01 C2'],
    ['752/10C0', '652 02 50 C0'], ['752/17FF00', '652 03 7F 17 22'], ['752/1081', '652 02 50 81'],
  ]));
  assert.deepEqual(await readPsaDtcs(session, model), []);
  await assert.rejects(readPsaDtcs(session, legacyBsi), /NRC/);
  assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')),
    ['81', '17FF00', '82', '10C0', '17FF00', '1081']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

function comparisonAdapter(reply) {
  const commands = [];
  let framing = 'fixed';
  let diagnosticSession = 'default';
  let header;
  let closed = false;
  return {
    commands,
    get closed() { return closed; },
    close() { closed = true; },
    async command(command) {
      commands.push(command);
      if (command.startsWith('ATSH')) header = command.slice(4);
      const response = await reply({ command, framing, diagnosticSession, header });
      if (command === 'ATV0') framing = 'fixed';
      if (command === 'ATV1' && response !== '?') framing = 'variable';
      if (command === '1003' && response?.includes('50 03')) diagnosticSession = '1003';
      if (command === '1001') diagnosticSession = 'default';
      return response ?? (command.startsWith('AT') ? 'OK' : 'NO DATA');
    },
  };
}

const oneEcu = { ecus: [{ id: 'TEST', models: [{ key: 'test' }] }] };
const extendedModel = { ...esp, services: ['10', '19', '22', '3E'],
  sessions: { '01': 'Default', '03': 'Extended' } };

function additionalIdentityReply(responseId, reference, selector, referenceOffset = 7) {
  const bytes = reference.match(/../g);
  const data = ['62', 'F0', '80', ...Array(referenceOffset).fill('00'), ...bytes,
    ...Array(22 - referenceOffset - bytes.length).fill('00')];
  return identityCanFrames(responseId, data, selector);
}

function identityCanFrames(responseId, data, selector) {
  const header = selector ? responseId + ' ' + selector : responseId;
  const firstFrameSize = selector ? 5 : 6;
  const nextFrameSize = firstFrameSize + 1;
  const length = data.length.toString(16).toUpperCase().padStart(2, '0');
  const frames = [header + ' 10 ' + length + ' ' + data.slice(0, firstFrameSize).join(' ')];
  for (let offset = firstFrameSize, sequence = 1; offset < data.length; offset += nextFrameSize, sequence++) {
    frames.push(header + ' 2' + sequence + ' ' + data.slice(offset, offset + nextFrameSize).join(' '));
  }
  return frames.join('\r');
}

test('the C4 II B7 live scan checks its documented socket routes with read-only probes', async () => {
  const [variant] = c4.variants;
  assert.equal(variant.architecture, 'AEE2010.full');
  assert.equal(variant.scanAvailable, true);
  const session = adapter(new Map([
    ['752/22F080', additionalIdentityReply('652', '9999999999', undefined, 0)],
    ['6B3/81', '693 03 C1 00 00'],
    ['6B3/82', '693 01 C2'],
  ]));
  const results = new Map();
  await scanPsaEcus(session, variant, catalog.models, (id, result) => results.set(id, result), { project: c4.code });
  assert.equal(results.size, 38);
  assert.equal(results.get('BSI').state, 'detected');
  assert.equal(results.get('FSE').state, 'detected');
  assert.equal(results.get('ABS').state, 'no-reply');
  assert.equal(results.get('CDPL').state, 'no-reply');
  const parkingBrakeStart = session.commands.indexOf('ATSH6B3');
  assert.deepEqual(session.commands.slice(parkingBrakeStart).filter(command => !command.startsWith('AT')).slice(0, 3),
    ['81', '21FE', '82']);
  assert.ok(session.commands.every(command => /^(?:AT.*|21[0-9A-F]{2}|22[0-9A-F]{4}|100[13]|10C0|1081|8[12])$/.test(command)));
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('the C1/107/Aygo B0 scan uses only the documented diesel ECU route', async () => {
  const [variant] = catalog.vehicles.find(({ code }) => code === 'B0').variants;
  const session = adapter(new Map([
    ['6A8/81', '688 03 C1 00 00'], ['6A8/82', '688 01 C2'],
    ['6A8/2180', identityCanFrames('688', ['61', '80', '96', '52', '56', '54', '80', ...Array(12).fill('00')])],
  ]));
  const results = new Map();
  await scanPsaEcus(session, variant, catalog.models, (id, result) => results.set(id, result), { project: 'B0' });
  assert.deepEqual([...results.keys()], ['CMM']);
  assert.equal(results.get('CMM').identity.variant, 'B0_1');
  assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['81', '2180', '82']);
  assert.match(diagnosticPinout('B0', variant).text, /pins 6 .* 14 /);
});

test('B7 rain sensor and seatbelt display use separate selectors on the same CAN pair', async () => {
  const [variant] = c4.variants;
  const ecus = variant.ecus.filter(({ id }) => ['CDPL', 'TNB', 'BPGA'].includes(id));
  let selector;
  const session = comparisonAdapter(({ command }) => {
    if (command.startsWith('ATCEA')) selector = command.slice(5);
    if (command === '22F080' && selector === '70') return additionalIdentityReply('710', '9665925480', '70');
    if (command === '22F080' && selector === '73') return additionalIdentityReply('710', '9665778780', '73');
  });
  const results = new Map();
  await scanPsaEcus(session, { ecus }, catalog.models, (id, result) => results.set(id, result), { project: 'B7' });
  assert.equal(results.get('CDPL').identity.variant, 'PLUIE_LUMINOSITE_B71_V1');
  assert.equal(results.get('TNB').identity.variant, 'B7_V1');
  assert.equal(results.get('BPGA').scenarios[0].extendedAddress, '75');
  assert.ok(session.commands.includes('ATCEA75'));
});

test('B78 BSI uses the secondary hardware reference already in its identification reply', async () => {
  const bsi = phase2.ecus.find(({ id }) => id === 'BSI');
  for (const [secondary, expected] of [['9819851480', 'B78_V10'], ['9999999999', undefined]]) {
    const session = comparisonAdapter(({ command }) => command === '22F080'
      ? additionalIdentityReply('652', '98091548800000' + secondary, undefined, 0) : undefined);
    let result;
    await scanPsaEcus(session, { ecus: [bsi] }, catalog.models, (_, value) => { result = value; }, { project: 'B78' });
    assert.equal(result.identity.variant, expected);
    assert.equal(result.identity.confidence, expected ? 'high' : 'ambiguous');
    assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['22F080']);
  }
});

test('B78 stabiliser resolves an ambiguous hardware reference only with a matching KWP edition reply', async () => {
  const stabiliser = phase2.ecus.find(({ id }) => id === 'DMTR');
  const cases = [
    ['06E4', 'B78_V1', 'matched'], ['06D3', 'B78_V3', 'matched'],
    ['FFFF', undefined, 'unresolved'], [undefined, undefined, 'no-reply'],
    ['negative', undefined, 'rejected'],
  ];
  for (const [edition, expected, state] of cases) {
    const editionReply = edition === 'negative' ? '69C 03 7F 21 31' :
      edition && identityCanFrames('69C', ['61', 'FE', ...Array(11).fill('00'), ...edition.match(/../g), ...Array(11).fill('00')]);
    const session = comparisonAdapter(({ command }) => ({
      '81': '69C 03 C1 00 00', '82': '69C 01 C2',
      '2180': identityCanFrames('69C', ['61', '80', '96', '74', '56', '67', '80', ...Array(17).fill('00')]),
      '21FE': editionReply,
    })[command]);
    let result;
    await scanPsaEcus(session, { ecus: [stabiliser] }, catalog.models, (_, value) => { result = value; }, { project: 'B78' });
    assert.equal(result.state, 'detected');
    assert.equal(result.identity.variant, expected);
    assert.equal(result.identity.confidence, expected ? 'high' : 'ambiguous');
    assert.equal(result.scenarios[0].variantCheck.state, state);
    assert.equal(result.scenarios[0].variantCheck.request, '21FE');
    if (state === 'rejected') assert.equal(result.scenarios[0].variantCheck.rejected, 0x31);
    assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), ['81', '2180', '21FE', '82']);
  }
});

test('identifies the B78 Phase 2 EDC17C60 on the shared CMM probe and reads faults only after a match', async () => {
  const cmm = phase2.ecus.find(({ id }) => id === 'CMM');
  const link = cmm.models.find(({ name }) => name === 'EDC17C60');
  const model = catalog.models[link.key];
  assert.equal(model.clearDtcs, false);
  for (const [part, matched] of [['923706', true], ['999999', false]]) {
    const session = comparisonAdapter(({ command }) => {
      if (command === '22F0FE') {
        return '688 10 1B 62 F0 FE 00 00 00\r688 21 00 00 00 00 00 00 00\r' +
          '688 22 00 00 00 00 00 00 00\r688 23 00 00 00 00 ' + part.match(/../g).join(' ');
      }
      if (command === '190209') return '688 03 59 02 FF';
    });
    let result;
    await scanPsaEcus(session, { ecus: [cmm] }, catalog.models, (_, value) => { result = value; },
      { project: 'B78', includeFaults: true });
    assert.equal(result.identity?.key, matched ? link.key : undefined);
    assert.equal(result.identity?.variant, matched ? 'B78_V20' : undefined);
    assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')),
      matched ? ['22F0FE', '190209'] : ['22F0FE']);
  }
});

test('the B78 scan isolates neighboring selectors and reads supported faults per route', async () => {
  const replies = new Map([
    ['730/70', additionalIdentityReply('710', '9813167380', '70')],
    ['730/71', additionalIdentityReply('710', '9816172980', '71')],
    ['730/72', additionalIdentityReply('710', '9816172880', '72')],
    ['731/41', additionalIdentityReply('711', '9800202080', '41', 0)],
    ['732/7A', additionalIdentityReply('712', '9809260680', '7A')],
  ]);
  let selector;
  const session = comparisonAdapter(({ command, header }) => {
    if (command.startsWith('ATCEA')) selector = command.slice(5);
    if (command === '22F080') return replies.get(header + '/' + selector);
    if (command === '22D400') return '710 ' + selector + ' 04 62 D4 00 02';
    if (command === '190209') return {
      '730/70': '710 70 03 59 02 09',
      '731/41': '711 41 03 59 02 09',
      '730/72': '710 71 03 59 02 09\r710 72 10 0B 59 02 09 05 62\r710 72 21 01 09 05 63 02 08',
      '730/71': '710 71 03 59 02 09',
    }[header + '/' + selector];
  });
  const ecus = phase2.ecus.filter(ecu => ecu.models.some(link => link.extendedScanAddress));
  const results = new Map();
  await scanPsaEcus(session, { ecus }, catalog.models, (id, result) => results.set(id, result),
    { project: 'B78', includeFaults: true });
  assert.deepEqual([...results].map(([id, result]) => [id, result.state]), [
    ['BPGA', 'no-reply'], ['CDPL', 'detected'], ['BAAS', 'detected'], ['ADDGO', 'detected'], ['ESV', 'detected'],
  ]);
  const wipers = results.get('ESV');
  assert.equal(wipers.modelKeys.length, 2);
  assert.deepEqual(wipers.scenarios.map(attempt => [attempt.extendedAddress, attempt.state, attempt.identity.variant]),
    [['72', 'detected', 'B78_V6'], ['71', 'detected', 'B78_V6']]);
  assert.deepEqual(wipers.faultReads.map(({ route, details }) => [route, details.map(row => row.label)]),
    [['730 → 710 · L72', ['P0562-01', 'P0563-02']], ['730 → 710 · L71', []]]);
  assert.equal(results.get('BAAS').faultReads, undefined);
  assert.ok(!session.commands.some(command => command.startsWith('14')));
  assert.deepEqual(session.commands.filter(command => !command.startsWith('AT')), [
    '22F080', '22F080', '190209', '22F080', '22F080', '190209',
    '22F080', '22D400', '22F080', '22D400', '190209', '190209',
  ]);
  for (const address of ['75', '70', '7A', '41', '72', '71']) {
    const index = session.commands.indexOf('ATTA' + address);
    const expected = [
      'ATTA' + address, 'ATCEA' + address, 'ATFCSD' + address + '300000', '22F080',
      ...(['72', '71'].includes(address) ? ['22D400'] : []),
      'ATFCSD300000', 'ATCEA', 'ATTAF1',
    ];
    assert.deepEqual(session.commands.slice(index, index + expected.length), expected);
  }
});

test('retrying a wiper variant only probes its selector and preserves the other wiper', async () => {
  const ecu = phase2.ecus.find(({ id }) => id === 'ESV');
  const left = ecu.models.find(({ name }) => name === 'MOTEV_UDS');
  function adapterFor({ leftReply = true, leftDirection } = {}) {
    let selector;
    return comparisonAdapter(({ command }) => {
      if (command.startsWith('ATCEA')) selector = command.slice(5);
      if (command === '22F080' && selector === '72') return additionalIdentityReply('710', '9816172880', '72');
      if (command === '22F080' && selector === '71' && leftReply) return additionalIdentityReply('710', '9816172980', '71');
      if (command === '22D400' && selector === '72') return '710 72 04 62 D4 00 01';
      if (command === '22D400' && selector === '71' && leftDirection) return '710 71 04 62 D4 00 ' + leftDirection;
    });
  }
  let original;
  await scanPsaEcus(adapterFor(), { ecus: [ecu] }, catalog.models, (_, value) => { original = value; }, { project: 'B78' });
  assert.deepEqual(original.scenarios.map(attempt => attempt.identity.variant), ['B78_V5', undefined]);

  const unmatched = await retryPsaIdentification(adapterFor({ leftReply: false }), ecu, catalog.models, left.key, original, 'B78');
  assert.equal(unmatched.retry.state, 'no-reply');
  assert.equal(unmatched.result, undefined);

  const session = adapterFor({ leftDirection: '02' });
  const { result } = await retryPsaIdentification(session, ecu, catalog.models, left.key, original, 'B78');
  assert.equal(result.state, 'detected');
  assert.strictEqual(result.scenarios[0], original.scenarios[0]);
  assert.deepEqual(result.scenarios.map(attempt => attempt.identity.variant), ['B78_V5', 'B78_V6']);
  assert.equal(original.scenarios[1].identity.variant, undefined);
  assert.deepEqual(session.commands.filter(command => command.startsWith('ATSH') || !command.startsWith('AT')),
    ['ATSH730', '22F080', '22D400']);
  assert.deepEqual(session.commands.filter(command => /^ATCEA[0-9A-F]{2}$/.test(command)), ['ATCEA71']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('regular B78 scan identifies the touchscreen, VCI and COM2008P on their own routes', async () => {
  const session = comparisonAdapter(({ command, header }) => {
    if (command === '190209') return (header === '743' ? '643' : '642') + ' 03 59 02 FF';
    if (command !== '22F080') return;
    return {
      '742': additionalIdentityReply('642', '9811015677'),
      '743': additionalIdentityReply('643', '9813040980'),
      '6C8': additionalIdentityReply('628', '9816746477', '48'),
    }[header];
  });
  const ecus = phase2.ecus.filter(({ id }) => ['HDC', 'EMF'].includes(id));
  const results = new Map();
  await scanPsaEcus(session, { ecus }, catalog.models, (id, result) => results.set(id, result),
    { project: 'B78', includeFaults: true });
  const steering = results.get('HDC');
  assert.equal(steering.modelKeys.length, 2);
  assert.equal(steering.identity.variant, 'B78_V31');
  assert.equal(steering.scenarios.find(({ requestId }) => requestId === '6C8').identity.variant, 'Q_B78_9');
  assert.equal(results.get('EMF').identity.variant, 'B78_V1');
  assert.deepEqual(results.get('EMF').faults, []);
  assert.deepEqual(session.commands.filter((command) => !command.startsWith('AT')), ['22F080', '22F080', '190209', '22F080', '190209']);
  const settingsStart = session.commands.indexOf('ATSH6C8');
  assert.deepEqual(session.commands.slice(settingsStart, settingsStart + 13), [
    'ATSH6C8', 'ATCRA628', 'ATFCSH6C8', 'ATFCSM1', 'ATV1',
    'ATTA48', 'ATCEA48', 'ATFCSD48300000', '22F080', 'ATFCSD300000', 'ATCEA', 'ATTAF1', 'ATV0',
  ]);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('a complete unknown part reference keeps a documented selector eligible without claiming a variant', async () => {
  const ecu = phase2.ecus.find(({ id }) => id === 'CDPL');
  const session = comparisonAdapter(({ command }) => {
    if (command === '22F080') return additionalIdentityReply('710', '9999999999', '70');
    if (command === '190209') return '710 70 10 07 59 02 09 05 62\r710 70 21 01 09';
  });
  let result;
  await scanPsaEcus(session, { ecus: [ecu] }, catalog.models, (_, value) => { result = value; },
    { project: 'B78', includeFaults: true });
  assert.equal(result.state, 'detected');
  assert.equal(result.identity.confidence, 'unmatched');
  assert.equal(result.identity.variant, undefined);
  assert.deepEqual(result.faultReads[0].details, [{ label: 'P0562-01', value: 'Test failed, Confirmed · Status $09', failing: true }]);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('one rain sensor probe identifies the alternate model on the shared B78 selector', async () => {
  const ecu = phase2.ecus.find(({ id }) => id === 'CDPL');
  const session = comparisonAdapter(({ command }) =>
    command === '22F080' ? additionalIdentityReply('710', '9665925480', '70') : undefined);
  let result;
  await scanPsaEcus(session, { ecus: [ecu] }, catalog.models, (_, value) => { result = value; }, { project: 'B78' });
  assert.equal(result.identity.variant, 'PLUIE_LUMINOSITE_B78_V1');
  assert.equal(ecu.models.find(link => link.key === result.identity.key)?.name, 'PLUIE_LUMINOSITE_UDS');
  assert.deepEqual(session.commands.filter(command => command === '22F080'), ['22F080']);
});

test('regular VCI identification requires the correct selector and part reference and handles adapter rejection', async () => {
  const vci = phase2.ecus.find(({ id }) => id === 'HDC').models.find(({ name }) => name === 'VCI');
  const ecus = [{ id: 'HDC', models: [vci] }];
  for (const [prefix, reference, expected] of [['68', '9816746477', 'no-reply'], ['48', '1234567890', 'invalid'],
    [undefined, '9816746477', 'unsupported']]) {
    const session = comparisonAdapter(({ command }) => {
      if (!prefix && command === 'ATCEA48') return '?';
      if (command === '22F080') return additionalIdentityReply('628', reference, prefix);
    });
    let result;
    await scanPsaEcus(session, { ecus }, catalog.models, (_, value) => { result = value; },
      { project: 'B78' });
    assert.deepEqual(result.scenarios.map(({ state }) => state), [expected]);
    assert.deepEqual(result.modelKeys, []);
    assert.equal(session.commands.includes('22F080'), Boolean(prefix));
    assert.ok(session.commands.includes('ATTAF1'));
    assert.equal(session.commands.at(-1), 'ATTP0');
  }
});

test('default scans stop after identification and use only variable framing for extended fallback', async () => {
  const scenarios = ['variable-default', 'variable-extended'];
  for (const [index, responder] of scenarios.entries()) {
    const session = comparisonAdapter(({ command, framing, diagnosticSession }) => {
      if (command === '1003') return '68D 02 50 03';
      if (command === '1001') return '68D 02 50 01';
      const current = framing + '-' + (diagnosticSession === '1003' ? 'extended' : 'default');
      if (command === '22F0FE' && current === responder) return '68D 04 62 F0 FE 01';
    });
    let result;
    await scanPsaEcus(session, oneEcu, { test: extendedModel }, (_, value) => { result = value; });
    assert.deepEqual(result.scenarios.map(({ id }) => id), scenarios.slice(0, index + 1));
    assert.equal(result.state, 'detected');
    assert.equal(result.scenarios.at(-1).state, 'detected');
    assert.equal(session.commands.at(-1), 'ATTP0');
  }
});

test('default scans probe each KWP candidate once and preserve handshake-only responses', async () => {
  const session = comparisonAdapter(({ command }) => ({
    '10C0': '652 02 50 C0', '1081': '652 02 50 81',
    '2181': '652 03 61 81 02',
  })[command]);
  const variant = { ecus: [{ id: 'TEST', models: [{ key: 'first' }, { key: 'second' }] }] };
  let result;
  await scanPsaEcus(session, variant, {
    first: { ...legacyBsi, probe: '2180' }, second: { ...legacyBsi, probe: '2181' },
  }, (_, value) => { result = value; });
  assert.deepEqual(result.scenarios.map(({ id, request }) => [id, request]), [
    ['variable-kwp', '2180'], ['variable-kwp', '2181'],
  ]);
  assert.deepEqual(result.modelKeys, ['first', 'second']);
  assert.deepEqual(result.connectionProfiles.first, { framing: 'variable', session: '10C0' });
  assert.deepEqual(result.connectionProfiles.second, { framing: 'variable', session: '10C0' });
});

async function compareOne(session, model = extendedModel, options = {}) {
  let result;
  await scanPsaEcus(session, oneEcu, { test: model }, (_, value) => { result = value; }, { scanMode: 'compare', ...options });
  return result;
}

test('comparison scans run all three UDS scenarios despite early success and deduplicate matching identities', async () => {
  const session = comparisonAdapter(({ command }) => ({
    '22F0FE': '68D 04 62 F0 FE 01', '1003': '68D 02 50 03', '1001': '68D 02 50 01',
  })[command]);
  const model = { ...extendedModel, parameters: [{ id: 'F0FE', length: 1, fields: [] }],
    identification: { request: '22F0FE', bits: '1.7-1.0' },
    variants: { synthetic: { parts: ['01'], cars: ['SYNTHETIC'] } } };
  const result = await compareOne(session, model, { project: 'SYNTHETIC' });
  assert.deepEqual(result.scenarios.map(s => [s.id, s.state]), [
    ['fixed-default', 'detected'], ['variable-default', 'detected'], ['variable-extended', 'detected'],
  ]);
  assert.equal(result.identity.confidence, 'high');
  assert.deepEqual(result.modelKeys, ['test']);
  assert.deepEqual(result.connectionProfiles.test, { framing: 'fixed', session: 'default' });
  assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')),
    ['22F0FE', '22F0FE', '1003', '22F0FE', '1001']);
  for (const attempt of result.scenarios) {
    const exchanges = session.commands.slice(attempt.exchangeStart, attempt.exchangeEnd);
    assert.equal(exchanges[0], 'ATSH6AD');
    assert.equal(exchanges.at(-1), 'ATV0');
    assert.ok(exchanges.includes(attempt.framing === 'fixed' ? 'ATV0' : 'ATV1'));
  }
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('comparison identifies an AAS-like ECU only with variable framing and extended session, then reuses that profile', async () => {
  const session = comparisonAdapter(({ command, framing, diagnosticSession }) => {
    if (command === '1003') return '68D 02 50 03';
    if (command === '1001') return '68D 02 50 01';
    if (command === '22F0FE' && framing === 'variable' && diagnosticSession === '1003') return '68D 04 62 F0 FE 01';
    if (command === '22D42E' && framing === 'variable' && diagnosticSession === '1003') return '68D 04 62 D4 2E 60';
    if (command === '190209' && framing === 'variable' && diagnosticSession === '1003') return '68D 03 59 02 FF';
    if (command === '14FFFFFF') return '68D 01 54';
  });
  const result = await compareOne(session);
  assert.deepEqual(result.scenarios.map(s => s.state), ['no-reply', 'no-reply', 'detected']);
  const model = { ...extendedModel, connectionProfile: result.connectionProfiles.test };
  assert.deepEqual(model.connectionProfile, { framing: 'variable', session: '1003' });
  const start = session.commands.length;
  const [parameter] = await readPsaParameters(session, model, ['D42E']);
  assert.equal(parameter.rows[0].value, '48 %');
  assert.deepEqual(await readPsaDtcs(session, model), []);
  assert.deepEqual(await clearPsaDtcs(session, model), { state: 'acknowledged', faults: [] });
  const later = session.commands.slice(start);
  assert.equal(later.filter(c => c === 'ATV1').length, 3);
  assert.equal(later.filter(c => c === '1003').length, 3);
  assert.equal(later.filter(c => c === '1001').length, 3);
  assert.equal(later.filter(c => c === '14FFFFFF').length, 1);
  const clearAt = later.indexOf('14FFFFFF');
  assert.equal(later[clearAt - 1], '190209');
  assert.equal(later[clearAt + 1], '190209');
});

test('variable default access is retained without an extended session, and unsupported session definitions are skipped', async () => {
  const session = comparisonAdapter(({ command, framing }) => {
    if (command === '22F0FE' && framing === 'variable') return '68D 04 62 F0 FE 01';
  });
  const model = { ...esp, services: ['22'], sessions: {} };
  const result = await compareOne(session, model);
  assert.deepEqual(result.scenarios.map(s => s.state), ['no-reply', 'detected', 'skipped']);
  assert.deepEqual(result.connectionProfiles.test, { framing: 'variable', session: 'default' });
  assert.ok(!session.commands.includes('1003'));
  assert.ok(!session.commands.some(c => c.startsWith('14')));
});

test('KWP compares both framings with its documented session and prefers an identification reply to a handshake only', async () => {
  const session = comparisonAdapter(({ command, framing }) => ({
    '10C0': '652 02 50 C0', '1081': '652 02 50 81',
    '2180': framing === 'variable' ? '652 03 61 80 01' : 'NO DATA',
  })[command]);
  const result = await compareOne(session, { ...legacyBsi, probe: '2180' });
  assert.deepEqual(result.scenarios.map(s => s.state), ['detected', 'detected']);
  assert.deepEqual(result.connectionProfiles.test, { framing: 'variable', session: '10C0' });
  assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')),
    ['10C0', '2180', '1081', '10C0', '2180', '1081']);
  assert.ok(!session.commands.includes('1003'));
});

test('unsupported variable framing preserves fixed responses and rejected UDS starts do not send identification', async () => {
  const unsupported = comparisonAdapter(({ command }) => {
    if (command === 'ATV1') return '?';
    if (command === '22F0FE') return '68D 04 62 F0 FE 01';
  });
  const result = await compareOne(unsupported);
  assert.deepEqual(result.scenarios.map(s => s.state), ['detected', 'unsupported', 'unsupported']);
  assert.ok(!unsupported.commands.includes('1003'));
  assert.equal(unsupported.commands.at(-1), 'ATTP0');
  const rejected = comparisonAdapter(({ command }) => ({
    '1003': '68D 03 7F 10 12', '1001': '68D 02 50 01',
  })[command]);
  const failure = await compareOne(rejected);
  assert.equal(failure.scenarios[2].state, 'rejected');
  assert.equal(failure.scenarios[2].rejected, 0x12);
  assert.equal(rejected.commands.filter(c => c === '22F0FE').length, 2);
  assert.ok(rejected.commands.includes('1001'));
});

test('stop waits for every scenario of the current ECU; cleanup failure interrupts before another target', async () => {
  let stopped = false;
  const session = comparisonAdapter(({ command }) => {
    if (command === '22F0FE') { stopped = true; return '68D 04 62 F0 FE 01'; }
    if (command === '1003') return '68D 02 50 03';
    if (command === '1001') return '68D 02 50 01';
  });
  const variant = { ecus: [...oneEcu.ecus, { id: 'NEXT', models: [{ key: 'test' }] }] };
  const outcomes = [];
  await scanPsaEcus(session, variant, { test: extendedModel }, (id, r) => outcomes.push([id, r]),
    { shouldStop: () => stopped, scanMode: 'compare' });
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0][1].scenarios.length, 3);
  const bad = comparisonAdapter(({ command }) => ({
    '1003': '68D 02 50 03', '1001': 'NO DATA',
  })[command]);
  const partial = [];
  await assert.rejects(scanPsaEcus(bad, variant, { test: extendedModel }, (id, r) => partial.push([id, r]), { scanMode: 'compare' }),
    /default diagnostic session/);
  assert.equal(partial.length, 1);
  assert.match(partial[0][1].scenarios[2].error, /default diagnostic session/);
  assert.equal(bad.closed, true);
  assert.equal(bad.commands.at(-1), 'ATTP0');
});

test('extended UDS reads serialize documented tester-present and reject arbitrary connection profiles', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const model = { ...extendedModel, connectionProfile: { framing: 'variable', session: '1003' } };
  const session = comparisonAdapter(({ command }) => ({
    '1003': '68D 02 50 03', '1001': '68D 02 50 01', '3E00': '68D 02 7E 00',
    '22D42E': '68D 04 62 D4 2E 60', '22D43A': '68D 03 7F 22 31',
  })[command]);
  await readPsaParameters(session, model, ['D42E', 'D43A'], () => { now += 1000; });
  assert.deepEqual(session.commands.filter(c => !c.startsWith('AT')),
    ['1003', '22D43A', '3E00', '22D42E', '1001']);
  const before = session.commands.length;
  await assert.rejects(readPsaDtcs(session, { ...model, connectionProfile: { framing: 'variable', session: '1002' } }),
    /supported connection profile/);
  assert.ok(!session.commands.slice(before).includes('1002'));
});

test('optional scan faults use the discovered framing after comparison and never clear DTCs', async () => {
  const session = comparisonAdapter(({ command, framing }) => {
    if (command === '22F0FE' && framing === 'variable') return '68D 04 62 F0 FE 01';
    if (command === '190209' && framing === 'variable') return '68D 03 59 02 FF';
    if (command === '1003') return '68D 03 7F 10 12';
    if (command === '1001') return '68D 02 50 01';
  });
  const result = await compareOne(session, extendedModel, { includeFaults: true });
  assert.deepEqual(result.faults, []);
  assert.deepEqual(result.faultDetails, []);
  assert.equal(session.commands.filter(c => c === '190209').length, 1);
  assert.ok(!session.commands.some(c => c.startsWith('14')));
  assert.equal(result.scenarios.length, 3);
});
