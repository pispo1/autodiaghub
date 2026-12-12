import assert from 'node:assert/strict';
import test from 'node:test';
import { makePsaDtcBatch, makePsaScan } from '../dist/history.mjs';
import { psaReportFile } from '../dist/psa-report.mjs';

const vehicle = { vehicle: 'B78', variant: 'Phase 2', variantId: 'phase2', time: 100 };

test('scan HTML has one row per responding module and associates faults with the recorded model', () => {
  const attempt = { id: 'variable-default', framing: 'variable', session: 'default', request: '22F080',
    requestId: '730', responseId: '710', state: 'detected' };
  const left = { ...attempt, extendedAddress: '71', modelKeys: ['MOTEV_UDS'], identity: { key: 'MOTEV_UDS', variant: 'V6' } };
  const right = { ...attempt, extendedAddress: '72', modelKeys: ['MOTED_UDS'], identity: { key: 'MOTED_UDS' },
    variantCheck: { request: '22D400', state: 'no-reply' } };
  const scan = makePsaScan({ ...vehicle, adapter: 'Test', firmware: '—', total: 1, outcome: 'complete',
    ecus: [{ id: 'ESV', name: 'Wiper motor', state: 'detected', scenarios: [left, right],
      faults: ['B1234-01'], faultModelKey: 'MOTEV_UDS' }], exchanges: [{ request: 'RAW_TEST_ONLY', response: 'OK' }],
  });
  const file = psaReportFile(scan);
  assert.match(file.name, /scan-.*\.html$/);
  assert.equal(file.type, 'text/html;charset=utf-8');
  assert.match(file.contents, /2 modules detected in 1 group/);
  assert.match(file.contents, /Left front wiper.*L71.*B1234-01/);
  assert.match(file.contents, /Right front wiper.*L72.*Not read.*Variant check \$22D400.*No matching reply/);
  assert.doesNotMatch(file.contents, /RAW_TEST_ONLY/);
});

test('batch HTML escapes imported content and supports batches saved before route details were stored', () => {
  const rows = [{ label: '<script>escape this</script>', value: 'Read failed & unavailable' }];
  const old = psaReportFile(makePsaDtcBatch({ ...vehicle, rows }));
  assert.match(old.contents, /&lt;script&gt;escape this&lt;\/script&gt;/);
  assert.match(old.contents, /Read failed &amp; unavailable/);
  assert.doesNotMatch(old.contents, /<script>|<link[^>]*href/);

  const exchanges = [{ request: '22F0FE', response: 'Identification only' },
    { request: '190209', response: '68D <raw reply>' }];
  const detailed = psaReportFile(makePsaDtcBatch({ ...vehicle, rows, exchanges, modules: [{
    name: 'ABS', route: '6AD → 68D', model: 'ESP90', summary: '1 fault code',
    details: [{ label: 'P0562-01', value: 'Status $09' }], exchangeStart: 1, exchangeEnd: 2,
  }] }));
  assert.match(detailed.contents, /<details><summary>Details<\/summary>.*P0562-01/);
  assert.match(detailed.contents, /class="print-details".*P0562-01/);
  assert.match(detailed.contents, /Raw exchanges<\/summary><pre>&gt; 190209\n68D &lt;raw reply&gt;/);
  assert.doesNotMatch(detailed.contents, /22F0FE/);
});

test('batch HTML shows failing codes inline and retains other confirmed codes in details and print', () => {
  const details = [{ label: 'B1328-11', value: 'Test failed · Status $09', failing: true },
    { label: 'B1003-55', value: 'Confirmed · Status $08', failing: false },
    { label: 'P0563-00', value: 'Confirmed · Status $08', failing: false }];
  const report = psaReportFile(makePsaDtcBatch({ ...vehicle, rows: details, modules: [{
    name: 'Example ECU', route: '752 → 652', model: 'Example', summary: '1 currently failing · 2 other confirmed', details,
  }] }));
  assert.match(report.contents, /<strong class="fault-count-failing">1 currently failing<\/strong> · 2 other confirmed/);
  assert.match(report.contents, /<dt>B1328-11<\/dt><dd>Test failed · Status \$09<span class="fault-characteristic">Characteristic · Short to ground/);
  assert.match(report.contents, /<details><summary>Other confirmed faults \(2\).*B1003-55.*Characteristic · Not configured/);
  assert.match(report.contents, /class="print-details".*B1003-55.*Characteristic · Not configured/);
  assert.match(report.contents, /<dt>P0563-00<\/dt><dd>Confirmed · Status \$08<\/dd>/);
});
