const keyPrefix = 'autodiaghub:reading:v1:';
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

const validConnectionProfile = profile => profile && ['fixed', 'variable'].includes(profile.framing) &&
  ['default', '1003', '10C0', '81'].includes(profile.session);
const validScenario = attempt => validConnectionProfile(attempt) && typeof attempt.id === 'string' &&
  typeof attempt.request === 'string' && typeof attempt.requestId === 'string' && typeof attempt.responseId === 'string' &&
  ['detected', 'rejected', 'invalid', 'no-reply', 'unsupported', 'skipped', 'error'].includes(attempt.state) &&
  optionalText(attempt.error) && (attempt.rejected === undefined ||
    (Number.isInteger(attempt.rejected) && attempt.rejected >= 0 && attempt.rejected <= 255));

const additionalRouteStates = {
  detected: 'Reference matched', unmatched: 'Reply received · reference unconfirmed', rejected: scanStateLabels.rejected,
  invalid: scanStateLabels.invalid, 'no-reply': scanStateLabels['no-reply'],
  unsupported: 'Adapter rejected route setup', error: 'Route check interrupted',
};

function validAdditionalRoute(route) {
  return typeof route?.requestId === 'string' && typeof route.responseId === 'string' &&
    typeof route.request === 'string' && typeof route.state === 'string' && Object.hasOwn(additionalRouteStates, route.state) &&
    (route.extendedAddress === undefined ||
      (typeof route.extendedAddress === 'string' && /^[0-9A-F]{2}$/.test(route.extendedAddress))) &&
    optionalText(route.note) && Array.isArray(route.names) && route.names.every((name) => typeof name === 'string') &&
    Array.isArray(route.matches) && route.matches.every((match) => typeof match?.name === 'string' &&
      typeof match.reference === 'string' && optionalText(match.variant));
}

function validScan(scan) {
  return [scan.vehicle, scan.variant, scan.variantId, scan.adapter, scan.firmware].every(value => typeof value === 'string') &&
    [undefined, 'variable', 'compare-sessions', 'quick', 'compare', 'legacy'].includes(scan.scanMode) &&
    (scan.additionalRoutes === undefined || (Array.isArray(scan.additionalRoutes) && scan.additionalRoutes.every(validAdditionalRoute))) &&
    [undefined, '', '6/14', '3/8'].includes(scan.pinPair) && ['complete', 'stopped', 'interrupted'].includes(scan.outcome) &&
    Number.isInteger(scan.total) && scan.total > 0 && Array.isArray(scan.ecus) && scan.ecus.length <= scan.total &&
    scan.ecus.every(ecu => typeof ecu?.id === 'string' && typeof ecu.name === 'string' &&
      typeof ecu.state === 'string' && Object.hasOwn(scanStateLabels, ecu.state) && optionalText(ecu.faultError) &&
      (ecu.scenarios === undefined || (Array.isArray(ecu.scenarios) && ecu.scenarios.every(validScenario))) &&
      (ecu.connectionProfiles === undefined || (ecu.connectionProfiles && typeof ecu.connectionProfiles === 'object' &&
        !Array.isArray(ecu.connectionProfiles) && Object.values(ecu.connectionProfiles).every(validConnectionProfile))) &&
      (ecu.rejected === undefined || (Number.isInteger(ecu.rejected) && ecu.rejected >= 0 && ecu.rejected <= 255)) &&
      (ecu.faults === undefined || (Array.isArray(ecu.faults) && ecu.faults.every(code => typeof code === 'string'))));
}

const validRows = (rows) => Array.isArray(rows) &&
  rows.every((row) => typeof row?.label === 'string' && typeof row.value === 'string');
const hasRows = (reading) => validRows(reading.rows) && reading.rows.length > 0;
const optionalText = (value) => value === undefined || typeof value === 'string';

function hasExchanges(exchanges) {
  return Array.isArray(exchanges) && exchanges.length > 0 && exchanges.every((exchange) =>
    typeof exchange?.request === 'string' &&
    (typeof exchange.response === 'string' || typeof exchange.error === 'string'));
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
  if (reading.exchanges !== undefined && !hasExchanges(reading.exchanges)) return false;
  if (!optionalText(reading.ecu) || !optionalText(reading.identifier) || !optionalText(reading.extra) ||
      (reading.rows !== undefined && !validRows(reading.rows)) ||
      (reading.explanations !== undefined && !validExplanations(reading.explanations)) ||
      (reading.codes !== undefined && (!Array.isArray(reading.codes) ||
        !reading.codes.every((code) => typeof code === 'string' && codePattern.test(code))))) return false;
  if (reading.modeId === 'PSA-SCAN') return validScan(reading);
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

export function makePsaReading({ vehicle, variant, variantId, ecu, model, modelKey, protocol, exchanges, explanations }, rows, time = Date.now()) {
  const reading = { modeId: 'PSA', vehicle, variant, ecu, model, protocol, time, rows };
  if (variantId !== undefined) reading.variantId = variantId;
  if (modelKey !== undefined) reading.modelKey = modelKey;
  if (exchanges?.length) reading.exchanges = exchanges;
  if (explanations?.length) reading.explanations = explanations;
  return isReading(reading) ? reading : null;
}

export function makePsaScan(details) {
  const scan = { modeId: 'PSA-SCAN', protocol: '11-bit CAN · 500 kbit/s', ...details };
  return isReading(scan) ? scan : null;
}

export function scanSummary(scan) {
  const confirmed = scan.ecus.filter(({ state }) => state === 'detected').length;
  const responded = confirmed + scan.ecus.filter(({ state }) => state === 'rejected').length;
  return scan.ecus.length + ' of ' + scan.total + ' checked · ' + responded + ' responded · ' + confirmed + ' confirmed responders';
}

export function scanRows(scan) {
  const rows = scan.ecus.flatMap(({ name, id, state, rejected, faults, faultError, scenarios = [] }) => [{
    label: name + ' (' + id + ')',
    value: [scanStateLabels[state], rejected === undefined || state !== 'rejected' ? '' :
      'NRC $' + rejected.toString(16).toUpperCase().padStart(2, '0'),
    faults ? (faults.join(', ') || 'No matching fault codes') : faultError].filter(Boolean).join(' · '),
  }, ...scenarios.map(attempt => ({
    label: id + ' · ' + (attempt.framing === 'variable' ? 'Variable DLC' : 'Fixed DLC') + ' · ' +
      (attempt.session === 'default' ? 'Default session' : '$' + attempt.session) + ' · $' + attempt.request +
      (attempt.extendedAddress ? ' · L' + attempt.extendedAddress : ''),
    value: [scanStateLabels[attempt.state] || attempt.state,
      attempt.rejected === undefined ? '' : 'NRC $' + attempt.rejected.toString(16).toUpperCase().padStart(2, '0'),
      attempt.identity?.variant, attempt.error].filter(Boolean).join(' · '),
  }))]);
  return rows.concat(additionalRouteRows(scan.additionalRoutes));
}

export function additionalRouteRows(routes = []) {
  return routes.map(({ names, requestId, responseId, extendedAddress, request, state, matches, note }) => ({
    label: [names.join(' / '), '$' + requestId + ' → $' + responseId,
      extendedAddress && 'L' + extendedAddress, '$' + request].filter(Boolean).join(' · '),
    value: [additionalRouteStates[state], ...matches.map(({ name, reference, variant }) =>
      [name, reference, variant].filter(Boolean).join(' · ')), note].filter(Boolean).join(' · '),
  }));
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
    reading.pinPair === selected.pinPair);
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

function readingKeys(storage) {
  const keys = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(keyPrefix)) keys.push(key);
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
  for (const key of readingKeys(storage)) storage.removeItem(key);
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
    if (reading.identifier !== selected.identifier || reading.protocol !== selected.protocol) return [];
    const entry = liveSample(reading);
    return entry?.label === sample.label && entry.unit === sample.unit
      ? [{ time: reading.time, value: entry.value }]
      : [];
  });
  points.sort((a, b) => a.time - b.time);
  return points.length < 2 ? null : { label: sample.label, unit: sample.unit, points };
}
