import { additionalRouteRows, isReading, makePsaReading, makePsaScan, makeReading, scanRows, scanSummary } from './history.mjs';
import { readGeneralOBD } from './modes.mjs';
import { additionalPsaRoutes, readPsaDtcs, readPsaParameters, recordedPsaCommand,
  scanAdditionalPsaRoutes, scanPsaEcus } from './psa.mjs';

const text = (value) => typeof value === 'string';
const date = (value) => text(value) && Number.isFinite(Date.parse(value));
const optionalText = (value) => value === undefined || text(value);

export function replayEntries(trace) {
  if (trace?.version !== 1 || !text(trace.adapter) || !date(trace.startedAt) ||
      !Array.isArray(trace.operations) || !Array.isArray(trace.exchanges) ||
      !trace.exchanges.every((item) => text(item?.request) && optionalText(item.response) &&
        optionalText(item.error) && optionalText(item.partialResponse))) {
    throw new Error('Choose an AutoDiagHub session trace JSON file.');
  }
  const entries = [];
  let end = 0;
  const addUngrouped = (until) => {
    if (until > end) entries.push({ name: 'Unassigned exchanges', startedAt: trace.startedAt,
      exchanges: trace.exchanges.slice(end, until) });
  };
  for (const [index, entry] of trace.operations.entries()) {
    const first = entry?.firstExchange;
    const count = entry?.exchangeCount;
    const limit = count === undefined
      ? trace.operations[index + 1]?.firstExchange ?? trace.exchanges.length
      : Number.isInteger(count) ? first + count : NaN;
    if (!text(entry?.name) || !date(entry.startedAt) || !optionalText(entry.error) ||
        !Number.isInteger(first) || first < end || !Number.isInteger(limit) ||
        limit < first || limit > trace.exchanges.length) {
      throw new Error('The trace contains invalid operation boundaries.');
    }
    addUngrouped(first);
    entries.push({ ...entry, exchanges: trace.exchanges.slice(first, limit) });
    end = limit;
  }
  addUngrouped(trace.exchanges.length);
  return entries;
}

function recordedSession(exchanges) {
  let index = 0;
  const peek = () => exchanges[index]?.request;
  return {
    peek,
    [recordedPsaCommand]: peek,
    done: () => index === exchanges.length,
    async command(request) {
      const exchange = exchanges[index];
      if (exchange?.request !== request) throw new Error('Recorded command sequence did not match.');
      index++;
      if (!text(exchange.response)) throw new Error(exchange.error || 'The recorded reply is missing.');
      return exchange.response;
    },
  };
}

function obdSelection(entry) {
  const reading = /^Reading mode \$([0-9A-F]{2})$/.exec(entry.name);
  const finding = entry.name === 'Finding supported identifiers';
  if (!reading && !finding) return;
  const commands = entry.exchanges.map(({ request }) => request)
    .filter((request) => /^(?:0[37A]|0[12569][0-9A-F]{2,4})$/.test(request));
  // Mode $05 starts with an adapter protocol probe before its own requests.
  const actual = commands[0] === '0100' && commands[1]?.startsWith('05') ? commands.slice(1) : commands;
  if (!actual.length) return;
  const [first] = actual;
  const modeId = reading?.[1] ?? first.slice(0, 2);
  if (!actual.every((command) => command.startsWith(modeId))) return;
  const readAll = finding && actual.some((command) => Number.parseInt(command.slice(2, 4), 16) % 32 !== 0);
  return { modeId, identifier: first.slice(2, 4), extra: first.slice(4), discover: finding, readAll };
}

export function replayOperationName(entry) {
  // Older exports used the live progress message as the operation name.
  return entry.name === 'Scanning ECUs' || entry.name.startsWith('Scanning ECUs · ') ? 'ECU scan' : entry.name;
}

export function needsReplayCatalog(entry) {
  return !entry.reading && text(entry.context?.vehicle) && text(entry.context.variant);
}

export function replayDestination(entry) {
  const modeId = entry.reading?.modeId;
  if (modeId === 'PSA' || modeId === 'PSA-SCAN' || needsReplayCatalog(entry)) return 'psa';
  if ((text(modeId) && /^0[1235679A]$/.test(modeId)) || /^Reading mode \$[0-9A-F]{2}$/.test(entry.name) ||
      entry.name === 'Finding supported identifiers') return 'obd';
  return null;
}

export function replayRawText(exchanges) {
  return exchanges.map(({ request, response, error, partialResponse }) =>
    [request, response ?? partialResponse, error].filter((value) => value !== undefined).join('\n')).join('\n\n');
}

async function recoverPsa(recorded, entry, catalog, time, adapter) {
  const { vehicle, variant, ecu, model: key } = entry.context;
  const car = catalog.vehicles.find(({ code }) => code === vehicle);
  const profile = car?.variants.find(({ id }) => id === variant);
  if (!profile?.scanAvailable) return null;
  if (entry.name.startsWith('Scanning ECUs')) {
    const ecus = [];
    const project = car.source.split('/').pop().replace(/\.yml$/, '');
    const scanRouteVersion = entry.context.scanRouteVersion ?? 1;
    const scanProfile = { ...profile, ecus: profile.ecus.map(ecu => ({
      ...ecu, models: ecu.models.filter(link =>
        (link.scanRouteVersion ?? catalog.models[link.key].scanRouteVersion ?? 1) <= scanRouteVersion)
        .map(link => scanRouteVersion >= 4 ? link : { ...link, extendedScanAddress: undefined }),
    })) };
    const recordedExtraVersion = scanRouteVersion >= 4 ? undefined :
      scanRouteVersion >= 2 ? 0 : (entry.context.additionalRouteVersion === 2 ? 2 : 1);
    const routes = entry.context.checkAdditionalRoutes === true
      ? additionalPsaRoutes(profile, catalog.models, project, recordedExtraVersion)
      : [];
    const additionalRoutes = [];
    const total = scanProfile.ecus.filter(({ models }) => models.length).length;
    const includeFaults = entry.exchanges.some(({ request }) => request === '190209' || request === '17FF00');
    const recordedMode = entry.context.scanMode;
    const scanMode = ['variable', 'compare-sessions', 'quick', 'compare', 'legacy'].includes(recordedMode) ? recordedMode :
      entry.exchanges.some(({ request }) => /^ATV[01]$/.test(request)) ? 'compare' : 'legacy';
    let interrupted = Boolean(entry.error);
    try {
      await scanPsaEcus(recorded, scanProfile, catalog.models, (id, result) => {
        ecus.push({ id, name: profile.ecus.find((item) => item.id === id).name, ...result });
      }, { project, includeFaults, scanMode,
        shouldStop: () => recorded.peek() === 'ATD' });
      if (ecus.length === total && routes.length && !recorded.done()) {
        await scanAdditionalPsaRoutes(recorded, routes, catalog.models, project,
          (result) => additionalRoutes.push(result),
          () => recorded.done() || (additionalRoutes.length > 0 && recorded.peek() === 'ATD'));
      }
    } catch {
      interrupted = true;
    }
    if (!ecus.length) return null;
    interrupted ||= !recorded.done();
    const outcome = interrupted ? 'interrupted' : ecus.length === total && additionalRoutes.length === routes.length ? 'complete' : 'stopped';
    const exchanges = entry.exchanges.map((exchange) => text(exchange.response) || text(exchange.error)
      ? exchange : { ...exchange, error: 'No reply recorded.' });
    return makePsaScan({ vehicle, variant: profile.label, variantId: variant, adapter, firmware: '—',
      ecus, total, time, outcome, includeFaults, scanMode, exchanges,
      ...(routes.length ? { additionalRoutes } : {}) });
  }

  const node = profile.ecus.find(({ id }) => id === ecu);
  const link = node?.models.find((candidate) => candidate.key === key);
  let model = link && catalog.models[key];
  if (!model) return null;
  const framing = entry.exchanges.find(({ request }) => /^ATV[01]$/.test(request))?.request;
  if (framing) model = { ...model, connectionProfile: {
    framing: framing === 'ATV1' ? 'variable' : 'fixed',
    session: model.protocol === 'KWP-PSA2000' ? (model.kwpSession === 'IS' ? '81' : '10C0') :
      entry.exchanges.some(({ request }) => request === '1003') ? '1003' : 'default',
  } };
  const context = { vehicle, variant: profile.label, variantId: variant, ecu: node.name + ' (' + node.id + ')',
    model: link.name, modelKey: key, protocol: model.protocol, exchanges: entry.exchanges };
  if (entry.name === 'Reading ECU trouble codes') {
    const faults = await readPsaDtcs(recorded, model);
    return makePsaReading(context, faults.length ? faults.map((fault) => ({
      label: fault.code, value: [fault.description, fault.flags?.join(', '), 'Status $' + fault.status].filter(Boolean).join(' · '),
    })) : [{ label: 'Trouble codes', value: 'No matching DTCs returned' }], time);
  }
  if (entry.name !== 'Reading ECU identification' &&
      !/^Reading \d+ selected (?:parameters|configuration records)$/.test(entry.name)) return null;
  const requestPattern = model.protocol === 'UDS' ? /^22([0-9A-F]{4})$/ : /^21([0-9A-F]{2})$/;
  const ids = entry.exchanges.flatMap(({ request }) => requestPattern.exec(request)?.slice(1) ?? []);
  const batch = await readPsaParameters(recorded, model, ids);
  if (!batch.some(({ rows }) => rows)) return null;
  const rows = batch.flatMap(({ parameter, rows, error }) => (rows || [{ label: parameter.name, value: error }])
    .map(({ label, value }) => ({ label: '$' + parameter.id + ' · ' + label, value })));
  const explanations = batch.map(({ explanation }) => ({ ...explanation, revision: catalog.revision }));
  return makePsaReading({ ...context, explanations }, rows, time);
}

export async function recoverReplayReading(entry, catalog, adapter) {
  if (!entry.exchanges.length) return null;
  if (entry.reading) {
    const reading = { ...entry.reading, exchanges: entry.exchanges };
    return isReading(reading) ? reading : null;
  }
  const isLegacyScan = entry.name.startsWith('Scanning ECUs') && catalog && needsReplayCatalog(entry);
  if (entry.error && !isLegacyScan) return null;
  const recorded = recordedSession(entry.exchanges);
  const time = Date.parse(entry.finishedAt || entry.startedAt);
  try {
    if (isLegacyScan) return await recoverPsa(recorded, entry, catalog, time, adapter);
    const selection = obdSelection(entry);
    const reading = selection
      ? makeReading(selection, { ...await readGeneralOBD(recorded, selection), exchanges: entry.exchanges }, time)
      : catalog && needsReplayCatalog(entry) ? await recoverPsa(recorded, entry, catalog, time, adapter) : null;
    return recorded.done() ? reading ?? null : null;
  } catch {
    return null;
  }
}

export function replayPreview(reading) {
  if (reading.modeId === 'PSA-SCAN') {
    const outcome = reading.outcome === 'complete' ? '' : ' · ' + reading.outcome;
    return [{ label: 'Scan', value: scanSummary(reading) + outcome }, ...replayDetectedRows(reading)];
  }
  if (reading.codes) return [{ label: 'Trouble codes', value: reading.codes.join(', ') || 'No trouble codes returned' }];
  return reading.rows;
}

export function replayDetectedRows(scan) {
  const ecus = scan.ecus.filter(({ state }) => state === 'detected');
  return [{ label: 'Detected ECUs', value: ecus.length ? String(ecus.length) : '0 · None detected' },
    ...scanRows({ ecus }), ...additionalRouteRows(scan.additionalRoutes)];
}
