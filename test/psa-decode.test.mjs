import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { correlatePsaIdentity, decodePsaReply, identifiedPsaModelKey, inspectPsaParameter } from '../dist/psa-decode.mjs';
import { parsePsaResponse, readPsaParameters, scanPsaEcus } from '../dist/psa.mjs';

const catalog = JSON.parse(readFileSync(new URL('../dist/psa/catalog.json', import.meta.url)));
const vehicle = catalog.vehicles.find(({ code }) => code === 'B78');
const phase2 = vehicle.variants.find(({ id }) => id === 'phase2');
const becb = phase2.ecus.find(({ id }) => id === 'BECB');
const [{ key }] = becb.models;
const model = catalog.models[key];

// Supplied B78 capture. Adapter framing is simulated independently of the payload.
const capture = new Map([
  ['10C0', '50 C0'],
  ['21C1', '61 C1 37 43 00 C9 02'],
  ['21C2', '61 C2 04 02 7C FF FF'],
  ['21D9', '61 D9 62 40 16 99 00'],
  ['21D7', '61 D7 98 14 65 37 80'],
  ['21D0', '61 D0 98 14 65 37 80'],
  ['21DA', '61 DA 00 03 FF FF FF'],
  ['21D8', '61 D8 04 40 FF FF 40'],
  ['1081', '50 81'],
]);

function simulatedAdapter(replies) {
  const commands = [];
  return {
    commands,
    async command(command) {
      commands.push(command);
      if (command.startsWith('AT')) return 'OK';
      const payload = replies.get(command);
      return payload ? '604 0' + payload.split(' ').length + ' ' + payload : 'NO DATA';
    },
  };
}

test('decodes the published BECB LID layouts and keeps every data byte in the B78 capture', () => {
  const decode = (request) => decodePsaReply(model, request, capture.get(request));
  assert.equal(phase2.architecture, 'AEE2010.ev');
  assert.deepEqual([model.protocol, model.requestId, model.responseId], ['KWP-PSA2000', '6C4', '604']);
  const c1 = decode('21C1');
  assert.equal(c1.id, 'C1');
  assert.equal(c1.status, 'partial');
  assert.equal(c1.source, key + '/lids/C1.yml');
  assert.deepEqual(c1.fields.map(({ value }) => value), ['15 °C', '67 %', 'Nominal (< 5%)']);
  assert.deepEqual([c1.rawHex, c1.rawDecimal], ['37 43 00 C9 02', '55 67 0 201 2']);
  const c2 = decode('21C2');
  assert.deepEqual(c2.fields.map(({ value }) => value), ['0.02 A', '4 Ah']);
  assert.equal(c2.rawHex, '04 02 7C FF FF');
  assert.deepEqual(decode('21D9').fields.map(({ value }) => value), [String(0x62401699), '00']);
  assert.deepEqual(decode('21DA').fields.map(({ value }) => value), ['BOSCH']);
  assert.equal(decode('21D8').fields[0].value, '1088');
  assert.equal(decode('21D8').status, 'partial');
  assert.equal(decode('21D0').fields[0].key, 'EQUIPMENT_PART_NUMBER');
  assert.equal(decode('21D7').fields[0].key, 'EQUIPMENT_ADDITIONAL_REFERENCE');
  assert.equal(decode('21D0').rawHex, '98 14 65 37 80');
  assert.equal(decode('21D7').rawHex, '98 14 65 37 80');
});

test('correlates an actual reference with the selected project instead of inferring it from a route', () => {
  const reply = decodePsaReply(model, '21 D7', capture.get('21D7'));
  assert.deepEqual(correlatePsaIdentity(becb.models, catalog.models, [reply], 'B78'), {
    confidence: 'high', key, variant: 'B78_V4', reference: '9814653780', request: '21D7',
  });
  assert.equal(correlatePsaIdentity(becb.models, catalog.models, [reply], 'C84').variant, 'C84C_V3');
  assert.equal(correlatePsaIdentity(becb.models, catalog.models, [reply], 'B5').confidence, 'unmatched');
  assert.equal(correlatePsaIdentity(becb.models, catalog.models, [{ ...reply, data: [0x98] }], 'B78').confidence, 'responding');
  const duplicates = [{ key }, { key: 'other' }];
  const ambiguous = correlatePsaIdentity(duplicates, { [key]: model, other: model }, [reply], 'B78');
  assert.equal(ambiguous.confidence, 'ambiguous');
  assert.equal(identifiedPsaModelKey(ambiguous), undefined);
});

test('selects BSI2010_EV when its part reference matches multiple software variants of the same model', () => {
  const bsi = phase2.ecus.find(({ id }) => id === 'BSI');
  const expected = bsi.models.find(({ name }) => name === 'BSI2010_EV').key;
  const reply = { request: '22F080', data: [0x98, 0x09, 0x15, 0x48, 0x80, ...Array(17).fill(0)] };
  const identity = correlatePsaIdentity(bsi.models, catalog.models, [reply], 'B78');
  assert.equal(identity.matches.length, 15);
  assert.equal(identifiedPsaModelKey(identity), expected);
  assert.equal(identity.variant, undefined);
});

test('matches the B78 Phase 2 CIROCCO equipment reference on the existing shared cluster route', () => {
  const cmb = phase2.ecus.find(({ id }) => id === 'CMB');
  const cirocco = cmb.models.find(({ name }) => name === 'CIROCCO');
  const cluster = cmb.models.find(({ name }) => name === 'CLUSTER_UDS');
  const software = { request: '22F0FE', data: [...Array(21).fill(0), 0x92, 0x32, 0x41], modelKeys: [cirocco.key] };
  const equipment = { request: '22F080', data: [0x98, 0x13, 0x59, 0x02, 0x80, ...Array(17).fill(0)],
    modelKeys: [cluster.key] };
  const identify = (...replies) => correlatePsaIdentity(cmb.models, catalog.models, replies, 'B78');
  const identity = identify(software, equipment);
  assert.deepEqual(identity.modelMatch, { key: cirocco.key, reference: '9813590280', request: '22F080' });
  assert.equal(identifiedPsaModelKey(identity), cirocco.key);
  assert.equal(identity.variant, undefined);
  assert.equal(identifiedPsaModelKey(identify(equipment)), undefined);
  assert.equal(identifiedPsaModelKey(identify(software, { ...equipment, modelKeys: [] })), undefined);
  assert.equal(identifiedPsaModelKey(identify(software, { ...equipment, data: equipment.data.slice(0, 5) })), undefined);
});

test('uses the captured session workflow to scan BECB and read its selected LIDs', async () => {
  const session = simulatedAdapter(capture);
  let scanned;
  await scanPsaEcus(session, { ecus: [becb] }, catalog.models, (_, value) => { scanned = value; }, { project: 'B78', scanMode: 'legacy' });
  assert.equal(scanned.identity.variant, 'B78_V4');
  const reads = await readPsaParameters(session, model, ['C1', 'D8']);
  assert.equal(reads.find(({ parameter }) => parameter.id === 'C1').decoded.fields[0].value, '15 °C');
  assert.ok(session.commands.includes('ATSH6C4'));
  assert.ok(session.commands.includes('ATCRA604'));
  assert.deepEqual(session.commands.filter((command) => !command.startsWith('AT')),
    ['10C0', '21D7', '1081', '10C0', '21C1', '21D8', '1081']);
  assert.equal(session.commands.at(-1), 'ATTP0');
});

test('reads stored BECB battery configuration with KWP and BSI configuration with UDS', async () => {
  const session = simulatedAdapter(new Map([
    ['10C0', '50 C0'], ['21B2', '61 B2 02 10 00 00 00'], ['1081', '50 81'],
  ]));
  const [battery] = await readPsaParameters(session, model, ['B2']);
  assert.equal(battery.parameter.access, 'read-write');
  assert.equal(battery.parameter.kind, 'config');
  assert.equal(battery.decoded.fields.find(({ key }) => key === 'BATTERY_TECHNOLOGY_TYPE').value, 'Sealed VRLA/VRLA2');
  assert.equal(battery.decoded.fields.find(({ key }) => key === 'TYPE_BATTERY_CONNECTED').value, '50 Amp hours');
  assert.deepEqual(session.commands.filter((command) => !command.startsWith('AT')), ['10C0', '21B2', '1081']);

  const bsi = catalog.models['diag/AEE2010.ev/BSI/BSI2010_EV'];
  const commands = [];
  const uds = { async command(command) {
    commands.push(command);
    return command.startsWith('AT') ? 'OK' : '652 04 62 23 B1 01';
  } };
  assert.equal((await readPsaParameters(uds, bsi, ['23B1']))[0].parameter.access, 'read-write');
  assert.deepEqual(commands.filter((command) => !command.startsWith('AT')), ['2223B1']);
  const overrides = [{ id: 'B2', access: 'write' }, { id: 'B2', alternatives: [{ access: 'write', variants: ['alt'] }] }];
  for (const override of overrides) {
    const restricted = { ...model, parameters: [{ ...battery.parameter, ...override }] };
    await assert.rejects(readPsaParameters(session, restricted, ['B2'], undefined, 'alt'), /Choose read parameters/);
  }
  assert.deepEqual(session.commands.filter((command) => !command.startsWith('AT')), ['10C0', '21B2', '1081']);
});

test('continues past an absent BECB and restores an acknowledged session after an unsuccessful read', async () => {
  const absent = simulatedAdapter(new Map());
  const outcomes = [];
  await scanPsaEcus(absent, { ecus: [becb, { ...becb, id: 'NEXT' }] }, catalog.models, (_, result) => outcomes.push(result.state));
  assert.deepEqual(outcomes, ['no-reply', 'no-reply']);
  const failed = simulatedAdapter(new Map([['10C0', '50 C0'], ['1081', '50 81']]));
  const [read] = await readPsaParameters(failed, model, ['C1']);
  assert.equal(read.explanation.status, 'error');
  assert.deepEqual(failed.commands.filter((command) => !command.startsWith('AT')), ['10C0', '21C1', '1081']);
});

test('preserves unknown and incomplete LIDs and validates KWP echo and negative replies', () => {
  const unknown = decodePsaReply(model, '21 01', '61 01 FF 0A');
  assert.deepEqual([unknown.status, unknown.rawHex, unknown.rawDecimal, unknown.source], ['undefined', 'FF 0A', '255 10', undefined]);
  const incomplete = decodePsaReply(model, '21 C1', '61 C1 37');
  assert.deepEqual([incomplete.status, incomplete.fields, incomplete.rawHex], ['raw', [], '37']);
  assert.equal(decodePsaReply(model, '21C1', '7F 21 31').status, 'error');
  assert.throws(() => decodePsaReply(model, '21C1', '61 C2 00'), /echo/);
  assert.throws(() => parsePsaResponse('604 02 50 81', '10C0', '604'), { kind: 'unconfirmed' });
  const unavailable = decodePsaReply(model, '21C2', '61 C2 04 02 87');
  assert.equal(unavailable.fields[1].status, 'invalid');
  assert.equal(unavailable.fields[1].value, 'Invalid value');
});

test('decodes signed scaling, bitfields, BCD, byte order, and explicit reserved values', () => {
  const parameter = {
    length: 7,
    fields: [
      { name: 'Signed', bits: '1.7-1.0', type: 'sint', factor: 0.5, offset: -2, unit: 'A' },
      { name: 'Counter', bits: '2.7-2.4', type: 'bcd' },
      { name: 'Flag', bits: '2.3', type: 'bool' },
      { name: 'Reserved', bits: '2.2-2.0', type: 'enum', values: { 3: { unused: true } } },
      { name: 'Unavailable', bits: '3.7-3.0', type: 'uint', invalid: [0xfe, 0xff], factor: 0.1 },
      { name: 'Label', bits: '4.7-4.0', type: 'enum', values: { 1: 'Known' } },
      { name: 'Little-endian', bits: '5.7-6.0', type: 'uint', byte_order: 'little_endian' },
      { name: 'Invalid BCD', bits: '7.7-7.0', type: 'bcd' },
    ],
  };
  const decoded = inspectPsaParameter(parameter, [0xfc, 0x9b, 0xff, 2, 0x34, 0x12, 0xaf]);
  assert.deepEqual(decoded.fields.map(({ value, status }) => [value, status]), [
    ['-4 A', 'decoded'], ['9', 'decoded'], ['Yes', 'decoded'], ['Reserved', 'invalid'],
    ['Unavailable', 'invalid'], [undefined, 'uninterpreted'], ['4660', 'decoded'], ['Invalid BCD digits', 'invalid'],
  ]);
  assert.equal(decoded.fields[0].rawDecimal, '252');
  assert.equal(decoded.fields[5].rawHex, '02');
});

test('uses a variant-specific alternative only after the variant is established', () => {
  const field = { name: 'Counter', bits: '1.7-1.0', type: 'uint' };
  const definition = { fields: [field], alternatives: [{ variants: ['alt'], fields: [{ ...field, factor: 2 }] }] };
  assert.equal(inspectPsaParameter(definition, [5]).status, 'raw');
  assert.equal(inspectPsaParameter(definition, [5], 'base').fields[0].value, '5');
  assert.equal(inspectPsaParameter(definition, [5], 'alt').fields[0].value, '10');
});
