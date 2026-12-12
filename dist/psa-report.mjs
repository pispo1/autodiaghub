import { failingFaultSummary, faultCharacteristic, faultCodeGroups, faultExchangeText, isReading, psaModuleName, respondingModules, scanRows, scanSummary } from './history.mjs';

const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => htmlEntities[char]);

export function supportsPsaReport(reading) {
  return ['PSA-SCAN', 'PSA-DTCS'].includes(reading?.modeId);
}

function detailList(rows) {
  return '<dl>' + rows.map(row => {
    const characteristic = faultCharacteristic(row);
    return '<dt>' + escapeHtml(row.label) + '</dt><dd>' + escapeHtml(row.value) +
      (characteristic ? '<span class="fault-characteristic">Characteristic · ' + escapeHtml(characteristic) + '</span>' : '') + '</dd>';
  }).join('') + '</dl>';
}

function reportFaultRows(rows) {
  const { visible, other } = faultCodeGroups(rows);
  const stored = other.length ? detailList(other) : '';
  return (visible.length ? detailList(visible) : '') +
    (stored ? '<details><summary>Other confirmed faults (' + other.length + ')</summary>' + stored + '</details>' +
      '<div class="print-details">' + stored + '</div>' : '');
}

function moduleRow(entry, exchanges) {
  const { name, route, model, variant, summary, details } = entry;
  const faults = entry.faultDetails ?? (details.some(row => typeof row.failing === 'boolean') ? details : undefined);
  const list = details.length && faults !== details ? detailList(details) : '';
  const expandable = list ? '<details><summary>Details</summary>' + list + '</details>' +
    '<div class="print-details">' + list + '</div>' : '';
  const raw = faultExchangeText(exchanges, entry);
  const rawDetails = raw ? '<details><summary>Raw exchanges</summary><pre>' + escapeHtml(raw) + '</pre></details>' : '';
  const count = failingFaultSummary(summary);
  const summaryHtml = count ? '<strong class="fault-count-failing">' + escapeHtml(count[0]) + '</strong>' + escapeHtml(count[1]) :
    escapeHtml(summary);
  return '<tr><th scope="row">' + escapeHtml(name) + '</th><td class="route">' + escapeHtml(route || '—') +
    '</td><td>' + escapeHtml(model || '—') + (variant ? '<br><span>' + escapeHtml(variant) + '</span>' : '') +
    '</td><td>' + summaryHtml + (faults ? reportFaultRows(faults) : '') + expandable + rawDetails + '</td></tr>';
}

function moduleTable(modules, exchanges) {
  if (!modules.length) return '<p>No modules detected.</p>';
  return '<div class="table-wrap"><table><thead><tr><th scope="col">Module</th><th scope="col">CAN route</th>' +
    '<th scope="col">Model and variant</th><th scope="col">Fault codes</th></tr></thead><tbody>' +
    modules.map(module => moduleRow(module, exchanges)).join('') + '</tbody></table></div>';
}

function scanReport(scan) {
  const modules = [];
  const otherResults = [];
  for (const ecu of scan.ecus) {
    const detected = respondingModules(ecu);
    if (!detected.length) {
      otherResults.push(...scanRows({ ecus: [ecu] }));
      continue;
    }
    const faultModule = ecu.faultModelKey
      ? detected.find(module => module.modelKey === ecu.faultModelKey)
      : detected.length === 1 ? detected[0] : undefined;
    for (const module of detected) {
      const { modelKey, route, identified, variant, attempts } = module;
      const model = modelKey?.split('/').pop();
      const details = scanRows({ ecus: [{ ...ecu, scenarios: attempts, faults: undefined, faultError: undefined }] }).slice(1);
      let summary = 'Not read';
      let faultDetails;
      if (module === faultModule && ecu.faults) {
        faultDetails = ecu.faultDetails ?? ecu.faults.map(code => ({ label: code, value: 'Status unavailable' }));
        summary = ecu.faults.length ? faultCodeGroups(faultDetails).summary :
          'No matching DTCs returned';
      } else if (module === faultModule && ecu.faultError) {
        summary = 'Read failed';
        details.unshift({ label: 'Fault-code read', value: ecu.faultError });
      }
      modules.push({ name: psaModuleName(model, ecu.name), route,
        model: model ? model + (identified ? '' : ' · unconfirmed') : 'Model unresolved',
        variant: variant || (identified ? 'Variant unresolved' : ''), summary, details, faultDetails });
    }
    if (!faultModule && (ecu.faults || ecu.faultError)) otherResults.push(scanRows({ ecus: [ecu] })[0]);
  }
  return '<p>' + escapeHtml(scanSummary(scan) + (scan.outcome === 'complete' ? '' : ' · ' + scan.outcome)) + '</p>' +
    (scan.error ? '<p>Scan interrupted · ' + escapeHtml(scan.error) + '</p>' : '') +
    moduleTable(modules) + (otherResults.length ? '<h2>Other scan results</h2>' + detailList(otherResults) : '');
}

export function psaReportFile(reading) {
  if (!supportsPsaReport(reading) || !isReading(reading)) return null;
  const scan = reading.modeId === 'PSA-SCAN';
  const title = scan ? 'PSA scan report' : 'PSA fault-code report';
  const timestamp = new Date(reading.time);
  const contents = scan ? scanReport(reading) : reading.modules ?
    moduleTable(reading.modules, reading.exchanges) + (reading.interruption ? '<p>Batch interrupted · ' + escapeHtml(reading.interruption) + '</p>' : '') :
    detailList(reading.rows);
  const metadata = [reading.vehicleProfileName, reading.vehicle, reading.variant, reading.pinPair && 'Pins ' + reading.pinPair]
    .filter(Boolean).join(' · ');
  return {
    name: 'autodiaghub-' + (scan ? 'scan-' : 'fault-codes-') + timestamp.toISOString().replaceAll(':', '-') + '.html',
    type: 'text/html;charset=utf-8',
    contents: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
  <title>${title} · AutoDiagHub</title>
  <style>
    :root { color-scheme: light; color: #15252a; background: #f5f8f8; font: 16px/1.5 system-ui, sans-serif; }
    body { margin: 0; }
    main { max-width: 70rem; margin: auto; padding: clamp(1rem, 4vw, 3rem); }
    header { border-bottom: 3px solid #177269; padding-bottom: 1rem; }
    h1 { margin: 0 0 .4rem; line-height: 1.15; }
    header p { margin: .25rem 0 0; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; background: white; }
    th, td { padding: .65rem .75rem; border-bottom: 1px solid #cfdddd; text-align: left; vertical-align: top; }
    thead { background: #dcece9; }
    td:last-child { width: 38%; }
    .route { font-family: ui-monospace, monospace; }
    summary { cursor: pointer; color: #165f56; }
    dl { margin: .5rem 0; overflow-wrap: anywhere; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; }
    dt { font-weight: 600; }
    dd { margin: 0 0 .45rem; }
    .fault-characteristic { display: block; font-size: .9em; }
    .fault-count-failing {
      display: inline-block;
      padding: .12em .5em;
      border: 1px solid #a92329;
      border-radius: .35rem;
      color: #fff5f5;
      background: #a92329;
    }
    .print-details { display: none; }
    @media (max-width: 35rem) { table { min-width: 34rem; } }
    @media print {
      .fault-count-failing { color: #a32020; background: transparent; }
      :root, table { background: white; color: black; }
      main { padding: 0; }
      .table-wrap { overflow: visible; }
      table { min-width: 0; }
      tr { break-inside: avoid; }
      details { display: none; }
      .print-details { display: block; }
    }
  </style>
</head>
<body>
<main>
  <header><h1>${title}</h1><p>${escapeHtml(metadata)}</p>
    <time datetime="${timestamp.toISOString()}">${escapeHtml(timestamp.toLocaleString())}</time></header>
  ${contents}
</main>
</body>
</html>
`,
  };
}
