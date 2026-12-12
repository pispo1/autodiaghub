import { identifiedPsaModelKey } from './psa-decode.mjs';

const keyPrefix = 'autodiaghub:reading:v1:';
const scanReusePrefix = 'autodiaghub:psa-last-scan:v1:';
const backupFormat = 'autodiaghub-history';
const hexByte = /^[0-9A-F]{2}$/;
const codePattern = /^[PCBU][0-3][0-9A-F]{3}$/;
const modesWithIds = ['01', '02', '05', '06', '09'];
const codeModes = ['03', '07', '0A'];
export const scanStateLabels = {
  detected: 'ECU responded',
  rejected: 'ECU replied · diagnostic request rejected',
  invalid: 'Invalid ECU reply',
  'no-reply': 'No matching reply',
};

const psaModuleNames = {
  MOTED_UDS: 'Right front wiper', MOTEV_UDS: 'Left front wiper',
  COM2008P: 'Steering column switch module', VCI: 'Steering wheel controls',
};

export const psaModuleName = (model, groupName) => Object.hasOwn(psaModuleNames, model) ? psaModuleNames[model] : groupName;

const variantCheckLabels = {
  matched: 'Variant identified', unresolved: 'Reply received · variant unresolved',
  rejected: 'Request rejected', invalid: 'Invalid reply', 'no-reply': 'No matching reply', error: 'Request interrupted',
};
const formatNrc = (code) => 'NRC $' + code.toString(16).toUpperCase().padStart(2, '0');

export function variantCheckStatus(check) {
  return [variantCheckLabels[check.state], check.rejected === undefined ? '' : formatNrc(check.rejected)]
    .filter(Boolean).join(' · ');
}

const validConnectionProfile = profile => profile && ['fixed', 'variable'].includes(profile.framing) &&
  ['default', '1003', '10C0', '81'].includes(profile.session);
const validScenario = attempt => validConnectionProfile(attempt) && typeof attempt.id === 'string' &&
  typeof attempt.request === 'string' && typeof attempt.requestId === 'string' && typeof attempt.responseId === 'string' &&
  ['detected', 'rejected', 'invalid', 'no-reply', 'unsupported', 'skipped', 'error'].includes(attempt.state) &&
  optionalText(attempt.error) && (attempt.variantCheck === undefined || validVariantCheck(attempt.variantCheck)) && (attempt.rejected === undefined ||
    (Number.isInteger(attempt.rejected) && attempt.rejected >= 0 && attempt.rejected <= 255));

function validVariantCheck(check) {
  return check && /^(?:21[0-9A-F]{2}|22[0-9A-F]{4})$/.test(check.request) && Object.hasOwn(variantCheckLabels, check.state) &&
    optionalText(check.error) && (check.rejected === undefined ||
      (Number.isInteger(check.rejected) && check.rejected >= 0 && check.rejected <= 255));
}

function validScan(scan) {
  return [scan.vehicle, scan.variant, scan.variantId, scan.adapter, scan.firmware].every(value => typeof value === 'string') &&
    [undefined, 'unverified'].includes(scan.scope) &&
    [undefined, 'variable', 'quick', 'compare', 'legacy'].includes(scan.scanMode) &&
    [undefined, '', '6/14', '3/8'].includes(scan.pinPair) && ['complete', 'stopped', 'interrupted'].includes(scan.outcome) &&
    Number.isInteger(scan.total) && scan.total > 0 && Array.isArray(scan.ecus) && scan.ecus.length <= scan.total &&
    scan.ecus.every(ecu => typeof ecu?.id === 'string' && typeof ecu.name === 'string' &&
      typeof ecu.state === 'string' && Object.hasOwn(scanStateLabels, ecu.state) && optionalText(ecu.faultError) &&
      optionalText(ecu.faultModelKey) &&
      (ecu.faultDetails === undefined || validRows(ecu.faultDetails)) &&
      (ecu.faultReads === undefined || (Array.isArray(ecu.faultReads) && ecu.faultReads.every(read =>
        read && typeof read.route === 'string' && optionalText(read.modelKey) &&
        (validRows(read.details) || typeof read.error === 'string')))) &&
      (ecu.scenarios === undefined || (Array.isArray(ecu.scenarios) && ecu.scenarios.every(validScenario))) &&
      (ecu.connectionProfiles === undefined || (ecu.connectionProfiles && typeof ecu.connectionProfiles === 'object' &&
        !Array.isArray(ecu.connectionProfiles) && Object.values(ecu.connectionProfiles).every(validConnectionProfile))) &&
      (ecu.rejected === undefined || (Number.isInteger(ecu.rejected) && ecu.rejected >= 0 && ecu.rejected <= 255)) &&
      (ecu.faults === undefined || (Array.isArray(ecu.faults) && ecu.faults.every(code => typeof code === 'string'))));
}

const validRows = (rows) => Array.isArray(rows) &&
  rows.every((row) => typeof row?.label === 'string' && typeof row.value === 'string' &&
    (row.failing === undefined || typeof row.failing === 'boolean'));
const hasRows = (reading) => validRows(reading.rows) && reading.rows.length > 0;
const optionalText = (value) => value === undefined || typeof value === 'string';

// Documented SAE J2012 failure types. Unknown and unspecified subtypes stay as code suffixes.
const faultCharacteristics = {
  '11': 'Short to ground',
  '12': 'Short to battery',
  '13': 'Open circuit',
  '14': 'Short to ground or open circuit',
  '55': 'Not configured',
  '62': 'Signal comparison fault',
  '87': 'Missing message',
  '92': 'Performance or incorrect operation',
  '96': 'Internal component fault',
};

export function faultCharacteristic({ label, value }) {
  // Saved batch rows may prefix the code with the module name.
  const subtype = /(?:^| · )[PBCU][0-3][0-9A-F]{3}-([0-9A-F]{2})$/.exec(label)?.[1];
  if (subtype && /(?:^| · )Status \$[0-9A-F]{2}$/.test(value)) return faultCharacteristics[subtype];
}

export function faultCodeGroups(rows) {
  const failing = rows.filter(row => row.failing === true);
  const other = rows.filter(row => row.failing === false);
  const unclassified = rows.length - failing.length - other.length;
  const grouped = rows.length > 0 && unclassified === 0;
  const summary = grouped ? failing.length + ' currently failing · ' + other.length + ' other confirmed' :
    rows.length + (rows.length === 1 ? ' fault code' : ' fault codes');
  return { summary, grouped, visible: grouped ? failing : rows, other: grouped ? other : [] };
}

export function failingFaultSummary(summary) {
  return /^([1-9]\d* currently failing)( · \d+ other confirmed)$/.exec(summary)?.slice(1);
}

function hasExchanges(exchanges) {
  return Array.isArray(exchanges) && exchanges.length > 0 && exchanges.every((exchange) =>
    typeof exchange?.request === 'string' &&
    (typeof exchange.response === 'string' || typeof exchange.error === 'string'));
}

export function faultExchangeText(exchanges, { exchangeStart, exchangeEnd }) {
  if (!exchanges || !Number.isInteger(exchangeStart) || !Number.isInteger(exchangeEnd) ||
      exchangeStart < 0 || exchangeEnd <= exchangeStart || exchangeEnd > exchanges.length) return '';
  return exchanges.slice(exchangeStart, exchangeEnd).map(({ request, response, error, partialResponse }) =>
    ['> ' + request, response || partialResponse, error].filter(Boolean).join('\n')).join('\n\n');
}

function validExplanations(explanations) {
  return Array.isArray(explanations) && explanations.every(item =>
    typeof item?.id === 'string' && typeof item.request === 'string' &&
    optionalText(item.response) && optionalText(item.note) && optionalText(item.status) &&
    optionalText(item.source) && optionalText(item.revision) && optionalText(item.rawDecimal) &&
    (item.fields === undefined || validRows(item.fields)));
}

export function isReading(reading) {
  if (!reading || !Number.isFinite(reading.time) ||
      !Number.isFinite(new Date(reading.time).getTime()) || typeof reading.protocol !== 'string') {
    return false;
  }
  if (!optionalText(reading.vehicleProfileId) || !optionalText(reading.vehicleProfileName)) return false;
  if (reading.exchanges !== undefined && !hasExchanges(reading.exchanges)) return false;
  if (!optionalText(reading.ecu) || !optionalText(reading.identifier) || !optionalText(reading.extra) ||
      (reading.rows !== undefined && !validRows(reading.rows)) ||
      (reading.explanations !== undefined && !validExplanations(reading.explanations)) ||
      (reading.codes !== undefined && (!Array.isArray(reading.codes) ||
        !reading.codes.every((code) => typeof code === 'string' && codePattern.test(code))))) return false;
  if (reading.modeId === 'PSA-SCAN') return validScan(reading);
  if (reading.modeId === 'PSA-LIVE') {
    return [reading.vehicle, reading.variant, reading.variantId].every(value => typeof value === 'string' && value) && hasRows(reading);
  }
  if (reading.modeId === 'PSA-DTCS') {
    return [reading.vehicle, reading.variant, reading.variantId].every(value => typeof value === 'string' && value) &&
      hasRows(reading) && optionalText(reading.interruption) &&
      (reading.modules === undefined || (Array.isArray(reading.modules) && reading.modules.length > 0 &&
        reading.modules.every(module => module && [module.name, module.route, module.model, module.summary]
          .every(value => typeof value === 'string') && optionalText(module.variant) && validRows(module.details))));
  }
  if (codeModes.includes(reading.modeId)) return Array.isArray(reading.codes);
  if (reading.modeId === 'PSA') {
    return ['vehicle', 'variant', 'ecu', 'model'].every((key) => typeof reading[key] === 'string' && reading[key]) &&
      optionalText(reading.variantId) && optionalText(reading.modelKey) && hasRows(reading);
  }
  return modesWithIds.includes(reading.modeId) &&
    (reading.batch === true || (typeof reading.identifier === 'string' && hexByte.test(reading.identifier))) &&
    (!['02', '05'].includes(reading.modeId) ||
      (typeof reading.extra === 'string' && hexByte.test(reading.extra))) &&
    hasRows(reading);
}

export function makePsaReading({ vehicle, variant, variantId, ecu, model, modelKey, protocol, exchanges, explanations,
  vehicleProfileId, vehicleProfileName }, rows, time = Date.now()) {
  const reading = { modeId: 'PSA', vehicle, variant, ecu, model, protocol, time, rows };
  if (variantId !== undefined) reading.variantId = variantId;
  if (modelKey !== undefined) reading.modelKey = modelKey;
  if (vehicleProfileId) Object.assign(reading, { vehicleProfileId, vehicleProfileName });
  if (exchanges?.length) reading.exchanges = exchanges;
  if (explanations?.length) reading.explanations = explanations;
  return isReading(reading) ? reading : null;
}

export function makePsaScan(details) {
  const scan = { modeId: 'PSA-SCAN', protocol: '11-bit CAN · 500 kbit/s', ...details };
  return isReading(scan) ? scan : null;
}

export function makePsaDtcBatch(details) {
  const batch = { modeId: 'PSA-DTCS', protocol: 'PSA diagnostics', ...details };
  return isReading(batch) ? batch : null;
}

export function makePsaLiveReading(details) {
  const reading = { modeId: 'PSA-LIVE', protocol: 'PSA diagnostics', ...details };
  return isReading(reading) ? reading : null;
}

export function respondingModules(ecu) {
  if (ecu.state !== 'detected') return [];
  const routes = new Map();
  for (const attempt of ecu.scenarios || []) {
    if (attempt.state !== 'detected') continue;
    const route = [attempt.requestId + ' → ' + attempt.responseId, attempt.extendedAddress && 'L' + attempt.extendedAddress]
      .filter(Boolean).join(' · ');
    if (!routes.has(route)) routes.set(route, []);
    routes.get(route).push(attempt);
  }
  if (!routes.size) routes.set('', []);
  return [...routes].map(([route, attempts]) => {
    const candidates = new Set(attempts.length ? attempts.flatMap(attempt => attempt.modelKeys || []) : ecu.modelKeys || []);
    const identities = attempts.map(attempt => attempt.identity);
    if (!attempts.length || candidates.has(identifiedPsaModelKey(ecu.identity))) identities.push(ecu.identity);
    const matchedKeys = new Set(identities.map(identifiedPsaModelKey).filter(Boolean));
    const identified = matchedKeys.size === 1;
    const modelKey = identified ? [...matchedKeys][0] : candidates.size === 1 ? [...candidates][0] : undefined;
    const variants = new Set(identities.filter(identity => identifiedPsaModelKey(identity) === modelKey)
      .map(identity => identity?.variant).filter(Boolean));
    const variantCheck = attempts.find(attempt => attempt.variantCheck?.state === 'matched')?.variantCheck ??
      attempts.find(attempt => attempt.variantCheck)?.variantCheck;
    return { route, modelKey, identified, candidates: [...candidates], variant: identified && variants.size === 1 ? [...variants][0] : undefined,
      variantCheck, attempts };
  });
}

export function scanFaultRead(ecu, module, moduleCount) {
  if (ecu.faultReads) return ecu.faultReads.find(read => read.route === module.route);
  if (ecu.faultModelKey ? ecu.faultModelKey !== module.modelKey : moduleCount !== 1) return;
  if (ecu.faultError) return { error: ecu.faultError };
  if (ecu.faults) return { details: ecu.faultDetails ?? ecu.faults.map(code => ({ label: code, value: 'Status unavailable' })) };
}

export function scanSummary(scan) {
  const detected = scan.ecus.filter(({ state }) => state === 'detected');
  const modules = detected.reduce((count, ecu) => count + respondingModules(ecu).length, 0);
  const rejected = scan.ecus.filter(({ state }) => state === 'rejected').length;
  const moduleCount = modules + (modules === 1 ? ' module' : ' modules');
  const groupCount = detected.length + (detected.length === 1 ? ' group' : ' groups');
  return [scan.scope === 'unverified' ? 'Verification' : '',
    scan.ecus.length + ' of ' + scan.total + (scan.total === 1 ? ' ECU group checked' : ' ECU groups checked'),
    moduleCount + ' detected in ' + groupCount, rejected ? rejected + ' rejected' : '']
    .filter(Boolean).join(' · ');
}

export function scanRows(scan) {
  return scan.ecus.flatMap(({ name, id, state, rejected, faults, faultError, scenarios = [] }) => [{
    label: name + ' (' + id + ')',
    value: [scanStateLabels[state], rejected === undefined || state !== 'rejected' ? '' :
      formatNrc(rejected),
    faults ? (faults.join(', ') || 'No matching fault codes') : faultError].filter(Boolean).join(' · '),
  }, ...scenarios.flatMap(attempt => [{
    label: id + ' · ' + (attempt.framing === 'variable' ? 'Variable DLC' : 'Fixed DLC') + ' · ' +
      (attempt.session === 'default' ? 'Default session' : '$' + attempt.session) + ' · $' + attempt.request +
      (attempt.extendedAddress ? ' · L' + attempt.extendedAddress : ''),
    value: [scanStateLabels[attempt.state] || attempt.state,
      attempt.rejected === undefined ? '' : formatNrc(attempt.rejected),
      attempt.identity?.variant, attempt.error].filter(Boolean).join(' · '),
  }, ...(attempt.variantCheck ? [{
    label: id + ' · Variant check $' + attempt.variantCheck.request +
      (attempt.extendedAddress ? ' · L' + attempt.extendedAddress : ''),
    value: variantCheckStatus(attempt.variantCheck),
  }] : [])])]);
}

export function compareScans(previous, selected) {
  const before = new Map(previous.ecus.map(ecu => [ecu.id, ecu]));
  const after = new Map(selected.ecus.map(ecu => [ecu.id, ecu]));
  const changes = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(id);
    const right = after.get(id);
    const details = [];
    if (left?.state !== right?.state) {
      details.push((scanStateLabels[left?.state] || 'Not checked') + ' → ' +
        (scanStateLabels[right?.state] || 'Not checked'));
    }
    if (left?.faults && right?.faults && left.modelKeys?.[0] === right.modelKeys?.[0]) {
      const added = [...new Set(right.faults.filter(code => !left.faults.includes(code)))];
      const removed = [...new Set(left.faults.filter(code => !right.faults.includes(code)))];
      if (added.length) details.push('Faults added ' + added.join(', '));
      if (removed.length) details.push('Faults absent on follow-up ' + removed.join(', '));
    }
    if (details.length) changes.push({ label: (right || left).name + ' (' + id + ')', value: details.join(' · ') });
  }
  return changes;
}

export function scanBaselines(readings, selected) {
  return readings.slice(readings.indexOf(selected) + 1).filter(reading =>
    reading.modeId === 'PSA-SCAN' && reading.vehicle === selected.vehicle && reading.variantId === selected.variantId &&
    reading.vehicleProfileId === selected.vehicleProfileId && reading.pinPair === selected.pinPair);
}

export function makeReading(selection, result, time = Date.now()) {
  const { modeId, identifier, extra, readAll } = selection;
  const { protocol, codes, rows, exchanges } = result;
  const reading = { modeId, time, protocol };
  if (exchanges?.length) reading.exchanges = exchanges;
  if (codes) {
    reading.codes = codes;
  } else if (rows) {
    if (readAll) reading.batch = true;
    else reading.identifier = identifier;
    if (modeId === '02' || modeId === '05') reading.extra = extra;
    reading.rows = rows;
  }
  return isReading(reading) ? reading : null;
}

export function traceSession(session, { timestamped = false } = {}) {
  const exchanges = [];
  return {
    exchanges,
    get closed() { return session.closed; },
    async command(request, timeout) {
      const exchange = { request };
      if (timestamped) exchange.startedAt = new Date().toISOString();
      exchanges.push(exchange);
      try {
        exchange.response = await session.command(request, timeout);
        return exchange.response;
      } catch (error) {
        exchange.error = error?.message ?? String(error);
        if (timestamped && typeof error?.partialResponse === 'string') exchange.partialResponse = error.partialResponse;
        throw error;
      } finally {
        if (timestamped) exchange.finishedAt = new Date().toISOString();
      }
    },
    close: (error) => session.close?.(error),
  };
}

export function rawExchangeFile(reading) {
  if (!reading?.exchanges?.length) return null;
  const { key, time, rows, codes, explanations, ...data } = reading;
  const timestamp = new Date(time).toISOString();
  return {
    name: 'autodiaghub-' + reading.modeId + '-' + timestamp.replaceAll(':', '-') + '.json',
    contents: JSON.stringify({ readAt: timestamp, ...data }, null, 2) + '\n',
  };
}

export function saveReading(storage, reading) {
  const key = keyPrefix + globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
  storage.setItem(key, JSON.stringify(reading));
  return key;
}

function readingKeys(storage, prefix = keyPrefix) {
  const keys = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

export function listReadings(storage) {
  const readings = [];
  for (const key of readingKeys(storage)) {
    const raw = storage.getItem(key);
    let reading;
    try {
      reading = JSON.parse(raw);
    } catch {
      continue;
    }
    if (isReading(reading)) readings.push({ ...reading, key });
  }
  return readings.sort((a, b) => b.time - a.time || a.key.localeCompare(b.key));
}

const scanReuseKey = (vehicle, variantId, profileId) => scanReusePrefix +
  JSON.stringify(profileId ? [vehicle, variantId, profileId] : [vehicle, variantId]);

export function deleteReusablePsaScan(storage, { vehicle, variantId, id }) {
  storage.removeItem(scanReuseKey(vehicle, variantId, id));
}
const reusableScan = ({ time, ecus }) => ({ time, ids: ecus.filter(ecu => ecu.state === 'detected').map(ecu => ecu.id) });
const isCompleteFullScan = (scan) => scan?.modeId === 'PSA-SCAN' && scan.outcome === 'complete' && scan.scope === undefined;

export function saveReusablePsaScan(storage, scan) {
  if (!isCompleteFullScan(scan)) return;
  const key = scanReuseKey(scan.vehicle, scan.variantId, scan.vehicleProfileId);
  const existing = latestReusablePsaScan(storage, scan.vehicle, scan.variantId, [], scan.vehicleProfileId);
  if (!existing || scan.time >= existing.time) storage.setItem(key, JSON.stringify(reusableScan(scan)));
}

export function latestReusablePsaScan(storage, vehicle, variantId, readings = listReadings(storage), profileId) {
  let cached;
  try {
    const data = JSON.parse(storage.getItem(scanReuseKey(vehicle, variantId, profileId)));
    if (data && Number.isFinite(data.time) && Number.isFinite(new Date(data.time).getTime()) &&
        Array.isArray(data.ids) && data.ids.every(id => typeof id === 'string')) cached = data;
  } catch {
    // A damaged or unavailable cache can be replaced by a completed history scan.
  }
  const saved = readings.find(scan => isCompleteFullScan(scan) &&
    scan.vehicle === vehicle && scan.variantId === variantId && scan.vehicleProfileId === profileId);
  return saved && (!cached || saved.time > cached.time) ? reusableScan(saved) : cached;
}

export function hasReusablePsaScans(storage) {
  return readingKeys(storage, scanReusePrefix).length > 0;
}

export function historyBackupFile(storage, time = Date.now()) {
  const readings = listReadings(storage);
  if (!readings.length) return null;
  const exportedAt = new Date(time).toISOString();
  return {
    name: 'autodiaghub-history-' + exportedAt.replaceAll(':', '-') + '.json',
    contents: JSON.stringify({ format: backupFormat, version: 1, exportedAt, readings }) + '\n',
  };
}

export function importHistoryBackup(storage, contents) {
  let backup;
  try {
    backup = JSON.parse(contents);
  } catch {
    throw new Error('The selected file is not valid JSON.');
  }
  if (backup?.format !== backupFormat || backup.version !== 1 || !Array.isArray(backup.readings)) {
    throw new Error('Choose a supported AutoDiagHub history backup.');
  }
  const keys = new Set();
  for (const entry of backup.readings) {
    const key = entry?.key;
    if (typeof key !== 'string' || !key.startsWith(keyPrefix) || key === keyPrefix || keys.has(key) || !isReading(entry)) {
      throw new Error('The backup contains an invalid saved reading. No readings were imported.');
    }
    keys.add(key);
  }

  const result = { imported: 0, skipped: 0, remaining: 0, firstKey: undefined };
  for (const { key, ...reading } of backup.readings) {
    try {
      if (storage.getItem(key) !== null) {
        result.skipped++;
        continue;
      }
      storage.setItem(key, JSON.stringify(reading));
      result.imported++;
      result.firstKey ??= key;
    } catch {
      result.remaining = backup.readings.length - result.imported - result.skipped;
      break;
    }
  }
  return result;
}

export function deleteReading(storage, key) {
  if (key.startsWith(keyPrefix)) storage.removeItem(key);
}

export function clearSavedReadings(storage) {
  for (const key of [...readingKeys(storage), ...readingKeys(storage, scanReusePrefix)]) storage.removeItem(key);
}

function liveSample({ modeId, batch, rows }) {
  const entry = rows?.[0];
  if (modeId !== '01' || batch || rows?.length !== 1 || entry.label === 'Raw PID data') return null;
  const match = /^(-?\d+(?:\.\d+)?) (\S.*)$/.exec(entry.value);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? { label: entry.label, value, unit: match[2] } : null;
}

export function trendFor(readings, selected) {
  const sample = liveSample(selected);
  if (!sample) return null;
  const points = readings.flatMap((reading) => {
    if (reading.identifier !== selected.identifier || reading.protocol !== selected.protocol ||
        reading.vehicleProfileId !== selected.vehicleProfileId) return [];
    const entry = liveSample(reading);
    return entry?.label === sample.label && entry.unit === sample.unit
      ? [{ time: reading.time, value: entry.value }]
      : [];
  });
  points.sort((a, b) => a.time - b.time);
  return points.length < 2 ? null : { label: sample.label, unit: sample.unit, points };
}
