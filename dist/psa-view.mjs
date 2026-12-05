import { latestReusablePsaScan, listReadings, makePsaReading, makePsaScan, rawExchangeFile,
  saveReusablePsaScan, scanStateLabels, scanSummary, traceSession } from './history.mjs';
import { availablePsaParameters, clearPsaDtcs, ecuIdentificationIds, formatHex,
  readPsaDtcs, readPsaParameters, scanPsaEcus, psaConnectionLabel,
  psaModelForRoute, psaScanRouteVersion } from './psa.mjs';
import { correlatePsaIdentity, decodePsaReply, definitionPath, identifiedPsaModelKey } from './psa-decode.mjs';

const selectionKey = 'autodiaghub:psa-selection:v1';
const searchText = (value) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const architecturePinoutSource = 'https://github.com/ludwig-v/arduino-psa-diag#pinout';
const readableHex = (payload) => payload.match(/../g)?.join(' ') || payload;
const isConfiguration = ({ kind }) => kind === 'config';
const decodingLabels = {
  decoded: 'Decoded from PSA-RE', partial: 'Partially decoded', undefined: 'No definition available',
  raw: 'Raw data only', invalid: 'Invalid, unavailable or reserved value', error: 'Communication error',
};
const fieldLabels = { decoded: 'Decoded', raw: 'Documented raw bytes', invalid: 'Invalid or reserved', uninterpreted: 'Raw value only' };
const referenceLabels = {
  EQUIPMENT_PART_NUMBER: 'Equipment part number', HARDWARE_REFERENCE: 'Hardware reference',
  SOFTWARE_REFERENCE: 'Software reference', SOFTWARE_EDITION: 'Software edition',
};

function sourceLink(revision, source, label = source) {
  if (!revision || !/^[a-f0-9]{40}$/.test(revision) || !source || !/^diag\/[\w./-]+\.yml$/.test(source)) return;
  const link = document.createElement('a');
  link.href = 'https://github.com/prototux/PSA-RE/blob/' + revision + '/' + source;
  link.textContent = label;
  return link;
}

function dataDetails(container, title, rows, renderValues) {
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const list = document.createElement('dl');
  summary.textContent = title;
  renderValues(list, rows);
  details.append(summary, list);
  container.append(details);
  return details;
}

function definitionRows({ fields, length, variants }) {
  const rows = fields.map(({ name, bits, type, unit, factor, offset, invalid, unused, values }) => ({
    label: name, value: [
      'Bits ' + bits, type, unit, factor !== undefined && 'Factor ' + factor, offset !== undefined && 'Offset ' + offset,
      unused && 'Reserved', invalid !== undefined && 'Unavailable raw value ' + invalid,
      values && Object.entries(values).map(([raw, entry]) =>
        '$' + Number(raw).toString(16).toUpperCase() + ' ' + (typeof entry === 'string' ? entry : entry.label || 'Reserved')).join(', '),
    ].filter(Boolean).join(' · '),
  }));
  if (length) rows.unshift({ label: 'Data length', value: length + ' bytes' });
  if (variants?.length) rows.unshift({ label: 'Documented variants', value: variants.join(', ') });
  return rows;
}

export function renderPsaExplanations(container, explanations = [], renderValues) {
  container.replaceChildren();
  for (const { id, request, response, fields, note, status, rawDecimal, source, revision } of explanations) {
    const rows = [{ label: 'Request', value: readableHex(request) }];
    if (response) rows.push({ label: 'Response payload', value: readableHex(response) });
    if (rawDecimal) rows.push({ label: 'Data bytes in decimal', value: rawDecimal });
    if (fields) rows.push(...fields);
    if (note) rows.push({ label: 'Result', value: note });
    const details = dataDetails(container, '$' + id + ' · ' + (decodingLabels[status] || 'Response details'), rows, renderValues);
    if (decodingLabels[status]) details.dataset.decoding = status;
    const link = sourceLink(revision, source);
    if (link) details.append(link);
  }
  container.hidden = explanations.length === 0;
}

export function diagnosticPinout(vehicleCode, { id, architecture }) {
  const psaCan = 'PSA diagnostic CAN uses vehicle pin 3 (CAN High) and pin 8 (CAN Low).';
  if (vehicleCode === 'B78') {
    let text = 'For PSA ECU scans, use an adapter or cable wired to vehicle pin 3 (CAN-DIAG High) and pin 8 (CAN-DIAG Low).';
    if (id === 'phase2') text += ' All 21 responding diagnostic addresses in the tested B78 Phase 2 scan were reached on this pair.';
    else if (id !== 'phase1') text += ' This is architecture-level guidance. Confirm the pinout for your exact variant.';
    return {
      text,
      source: id === 'phase1'
        ? 'https://diagnostdata.com/citroen/c4-picasso/ii-2013-2016/remont/general-points/general-points/presentation-multiplexed-structure-aee2010-full/'
        : architecturePinoutSource,
    };
  }
  if (vehicleCode === 'B58' && id === 'picasso') {
    return { text: psaCan, source: 'https://citroens-club.ru/applications/core/interface/file/attachment.php?id=94208' };
  }
  const family = architecture.split('.')[0];
  if (family === 'AEE2004' || family === 'AEE2010') {
    return { text: psaCan + ' This is architecture-level guidance. Confirm the pinout for your exact variant.',
      source: architecturePinoutSource };
  }
  if (family === 'NEA2020') {
    return { text: 'The NEA2020 reference lists diagnostic CAN on vehicle pin 6 (CAN High) and pin 14 (CAN Low). Confirm the pinout for your exact variant.',
      source: architecturePinoutSource };
  }
  return { text: 'No documented pinout is available in the app for this variant. Check the vehicle wiring diagram.' };
}

export function mountPsaView({ element, status, renderValues, runOperation, persistReading, downloadFile, reportVehicleReply, renderReadTime, onReusableScanSaved }) {
  const section = element('psa-section');
  const vehiclePicker = element('psa-vehicle');
  const vehicleSearch = element('psa-vehicle-search');
  const variantPicker = element('psa-variant');
  const ecuPicker = element('psa-ecu');
  const modelPicker = element('psa-model');
  const scanButton = element('psa-scan');
  const reuseButton = element('psa-reuse-scan');
  const includeFaults = element('psa-include-faults');
  const stopScan = element('psa-stop-scan');
  const progress = element('psa-progress');
  const responderList = element('psa-responders');
  const resultFilters = element('psa-result-filters');
  const retryButton = element('psa-retry');
  const ecuTitle = element('psa-ecu-title');
  const saveScan = element('psa-save-scan');
  const downloadScan = element('psa-download-scan');
  const identifyButton = element('psa-identify');
  const dtcButton = element('psa-read-dtcs');
  const clearButton = element('psa-clear-dtcs');
  const confirmClear = element('psa-confirm-clear');
  const cancelClear = element('psa-cancel-clear');
  const saveButton = element('psa-save');
  const captureForm = element('psa-capture-form');
  const captureResults = element('psa-capture-results');
  const referenceRows = new Map();
  const results = new Map();
  const verifiedEcus = new Set();
  const catalogRows = new Map();
  let catalog;
  let selectedVariant;
  let connected = false;
  let busy = false;
  let loading = false;
  let pendingReading;
  let pendingScan;
  let lastScan;
  let scanning = false;
  let stopRequested = false;
  let dtcsRead = false;
  let readTime;
  let previousConnection = false;
  let resultFilter = 'detected';
  let captureVariant;
  const scanDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const parameterPicker = mountReadPicker({
    details: 'psa-parameter-details', field: 'psa-parameter-field', search: 'psa-parameter-search',
    list: 'psa-parameters', count: 'psa-parameter-count', selected: 'psa-selected-count',
    clear: 'psa-clear-selection', read: 'psa-read-parameter',
  }, 'parameters');
  const configPicker = mountReadPicker({
    details: 'psa-config-details', field: 'psa-config-field', search: 'psa-config-search',
    list: 'psa-config-items', count: 'psa-config-count', selected: 'psa-config-selected',
    clear: 'psa-config-clear', read: 'psa-read-config',
  }, 'configuration');

  function currentEcu() {
    return selectedVariant?.ecus.find(({ id }) => id === ecuPicker.value);
  }

  function currentModel() {
    const model = psaModelForRoute(catalog?.models[modelPicker.value], currentModelLink());
    const connectionProfile = verifiedEcus.has(ecuPicker.value)
      ? results.get(ecuPicker.value)?.connectionProfiles?.[modelPicker.value] : undefined;
    return model && connectionProfile ? { ...model, connectionProfile } : model;
  }

  function currentModelLink() {
    const ecu = currentEcu();
    return ecu?.models.find(({ key }) => key === modelPicker.value) ??
      ecu?.referenceModels?.find(({ key }) => key === modelPicker.value);
  }

  function currentVehicle() {
    return catalog.vehicles.find(({ code }) => code === vehiclePicker.value);
  }

  function currentProject() {
    return currentVehicle().source.split('/').pop().replace(/\.yml$/, '');
  }

  function currentIdentity() {
    const result = results.get(ecuPicker.value);
    return result?.scenarios?.find(({ identity }) => identifiedPsaModelKey(identity) === modelPicker.value)?.identity ?? result?.identity;
  }

  function verifiedVariant() {
    const identity = currentIdentity();
    return identity?.key === modelPicker.value ? identity.variant : undefined;
  }

  function explanationFields({ fields }) {
    return fields.map(({ name, status: fieldStatus, rawHex, rawDecimal, detail }) => ({
      label: name, value: [
        fieldLabels[fieldStatus], rawHex && 'Raw $' + rawHex + ' (' + rawDecimal + ')', detail,
      ].filter(Boolean).join(' · '),
    }));
  }

  function canRead() {
    const model = currentModel();
    return verifiedEcus.has(ecuPicker.value) && results.get(ecuPicker.value)?.modelKeys.includes(modelPicker.value) &&
      currentEcu()?.models.some(({ key }) => key === modelPicker.value) && !model?.identificationOnly &&
      (!model?.requiresIdentification || Boolean(verifiedVariant()));
  }

  function update(isConnected, isBusy) {
    connected = isConnected;
    busy = isBusy;
    scanButton.disabled = !connected || busy || !selectedVariant?.scanAvailable;
    scanButton.textContent = lastScan || results.size ? 'Force full rescan' : 'Scan ECUs';
    reuseButton.hidden = !lastScan?.ids.length;
    reuseButton.disabled = busy || reuseButton.hidden || verifiedEcus.size > 0;
    parameterPicker.update();
    configPicker.update();
    const result = results.get(ecuPicker.value);
    retryButton.hidden = !result || (result.state === 'detected' && verifiedEcus.has(ecuPicker.value));
    retryButton.disabled = !connected || busy || retryButton.hidden;
    retryButton.textContent = result?.state === 'detected' ? 'Verify this ECU' : 'Retry this ECU';
    identifyButton.disabled = !connected || busy || !canRead();
    dtcButton.disabled = !connected || busy || !canRead() || !currentModel()?.readDtcs;
    clearButton.disabled = dtcButton.disabled || !dtcsRead || !currentModel()?.clearDtcs;
    clearButton.hidden = !dtcsRead || !currentModel()?.clearDtcs;
    confirmClear.disabled = clearButton.disabled;
    for (const picker of [vehiclePicker, vehicleSearch, ecuPicker, modelPicker, includeFaults]) {
      picker.disabled = busy;
    }
    for (const button of responderList.querySelectorAll('button')) button.disabled = busy;
    variantPicker.disabled = busy || !vehiclePicker.value;
    if (previousConnection && readTime !== undefined) {
      renderReadTime('psa-read-time', readTime, connected ? 'Previous connection' : 'Last reading · disconnected');
    }
  }

  function currentStatus(ecu) {
    const result = results.get(ecu.id);
    if (result?.state === 'detected') {
      return verifiedEcus.has(ecu.id) ? 'Verified on this connection' : 'Last seen ' + scanDate.format(result.lastSeen);
    }
    if (result) return scanStateLabels[result.state];
    if (!ecu.models.length && ecu.referenceModels?.length) return 'Offline definitions · CAN addresses conflict';
    return ecu.models.length ? 'Ready to scan' : 'Catalog only';
  }

  function refreshScanReuse(readings) {
    lastScan = undefined;
    if (!selectedVariant?.scanAvailable) return;
    try {
      lastScan = latestReusablePsaScan(localStorage, vehiclePicker.value, selectedVariant.id, readings);
    } catch {
      // Scanning still works without browser storage.
    }
    update(connected, busy);
  }

  function mountReadPicker(ids, group) {
    const controls = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, element(id)]));
    const selected = new Set();
    let parameters = [];

    function updateButtons() {
      controls.field.disabled = busy;
      controls.read.disabled = !connected || busy || !canRead() || selected.size === 0;
      controls.clear.disabled = busy || selected.size === 0;
      controls.selected.textContent = selected.size + ' selected';
    }

    function render() {
      const query = searchText(controls.search.value.trim());
      const visible = parameters.filter(({ id, name, fields }) =>
        [id, '$' + id, name, ...fields.map((field) => field.name)]
          .some((value) => searchText(value ?? '').includes(query)));
      controls.list.replaceChildren();
      for (const { id, name, fields } of visible) {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = id;
        checkbox.checked = selected.has(id);
        const fieldNames = group === 'configuration' && /^Data record /i.test(name)
          ? fields.filter(({ unused }) => !unused).slice(0, 2).map((field) => field.name) : [];
        label.append(checkbox, ['$' + id, ...(fieldNames.length ? fieldNames : [name])].join(' · '));
        controls.list.append(label);
      }
      controls.count.textContent = visible.length + (group === 'configuration' ? ' configuration records' : ' matching parameters');
      updateButtons();
    }

    controls.search.addEventListener('input', render);
    controls.list.addEventListener('change', ({ target }) => {
      if (target.checked) selected.add(target.value);
      else selected.delete(target.value);
      updateButtons();
    });
    controls.clear.addEventListener('click', () => {
      selected.clear();
      render();
    });
    controls.read.addEventListener('click', () => {
      if (!controls.read.disabled) runParameterRead([...selected], group);
    });
    return {
      update: updateButtons,
      reset(available) {
        parameters = available.filter((entry) => isConfiguration(entry) === (group === 'configuration'));
        selected.clear();
        controls.search.value = '';
        controls.details.hidden = parameters.length === 0;
        controls.details.open = false;
        render();
      },
    };
  }

  function clearResult() {
    readTime = undefined;
    previousConnection = false;
    renderReadTime('psa-read-time');
    renderValues(element('psa-values'));
    renderPsaExplanations(element('psa-explanations'), [], renderValues);
    element('psa-raw-replies').replaceChildren();
    element('psa-download-exchange').hidden = true;
    pendingReading = undefined;
    element('psa-save-actions').hidden = true;
    saveButton.disabled = false;
    status('psa-save-status', '');
  }

  function hideConfirmation() {
    element('psa-clear-confirmation').hidden = true;
  }

  function markLastReading() {
    if (readTime !== undefined) renderReadTime('psa-read-time', readTime, 'Last reading');
  }

  function showModel() {
    const model = currentModel();
    const variant = verifiedVariant();
    const available = availablePsaParameters(model, variant);
    parameterPicker.reset(available);
    configPicker.reset(available);
    identifyButton.hidden = !ecuIdentificationIds(model, variant).length;
    dtcButton.hidden = !model?.readDtcs;
    dtcButton.textContent = 'Read fault codes';
    dtcsRead = false;
    hideConfirmation();
    element('psa-read').hidden = !canRead() || (!available.length && !model?.readDtcs);
    clearResult();
    element('psa-model-sections').hidden = !model;
    captureForm.reset();
    captureVariant = undefined;
    captureResults.replaceChildren();
    status('psa-capture-status', '');
    element('psa-definition-list').replaceChildren();
    renderModelOverview();
    showEcuHistory();
    if (element('psa-definition-details').open) showDefinitions();
    status('psa-read-status', '');
    update(connected, busy);
  }

  function showSnapshot(rows, exchanges, explanations) {
    const vehicle = currentVehicle();
    const selected = modelPicker.selectedOptions[0];
    const ecu = currentEcu();
    renderValues(element('psa-values'), rows);
    renderPsaExplanations(element('psa-explanations'), explanations, renderValues);
    readTime = Date.now();
    previousConnection = false;
    renderReadTime('psa-read-time', readTime, 'Read at');
    pendingReading = makePsaReading({
      vehicle: vehicle.code,
      variant: selectedVariant.label,
      variantId: selectedVariant.id,
      ecu: ecu.name + ' (' + ecu.id + ')',
      model: ecu.models.find(({ key }) => key === selected.value).name,
      modelKey: selected.value,
      protocol: currentModel().protocol,
      exchanges,
      explanations,
    }, rows, readTime);
    element('psa-save-actions').hidden = !pendingReading;
    showRawReplies(exchanges);
  }

  function showFaults(faults, exchanges) {
    const rows = faults.map(({ code, description, status: dtcStatus, flags }) => ({
      label: code,
      value: [description, flags?.join(', '), 'Status $' + dtcStatus].filter(Boolean).join(' · '),
    }));
    if (!rows.length) rows.push({ label: 'Trouble codes', value: 'No matching DTCs returned' });
    showSnapshot(rows, exchanges);
  }

  function showRawReplies(exchanges) {
    const container = element('psa-raw-replies');
    container.replaceChildren();
    if (!exchanges?.length) return;
    const raw = document.createElement('pre');
    raw.className = 'raw-exchange';
    raw.textContent = exchanges.map(({ request, response, partialResponse, error }) =>
      [request, response ?? partialResponse, error].filter((value) => value !== undefined).join('\n')).join('\n\n');
    container.append(raw);
    element('psa-download-exchange').hidden = !pendingReading;
  }

  function showDefinitions() {
    const model = currentModel();
    if (!model) return;
    const source = sourceLink(catalog.revision, model.source);
    const header = element('psa-definition-source');
    header.replaceChildren();
    if (source) header.append(source, ' · ' + catalog.revision.slice(0, 12));
    const rows = [
      { label: 'Read protocol', value: model.protocol },
      { label: 'Documented services', value: (model.services || []).map((id) => '$' + id).join(', ') },
      ...Object.entries(model.sessions || {}).map(([id, value]) => ({ label: 'Session $' + id, value })),
    ];
    renderValues(element('psa-definition-info'), rows.filter(({ value }) => value));
    const container = element('psa-definition-list');
    container.replaceChildren();
    for (const parameter of model.parameters) {
      const { id, name } = parameter;
      const details = dataDetails(container, '$' + id + ' · ' + name, [], renderValues);
      details.addEventListener('toggle', () => {
        if (details.open) renderValues(details.querySelector('dl'), definitionRows(parameter));
      }, { once: true });
      const link = sourceLink(catalog.revision, definitionPath(model, parameter));
      if (link) details.append(link);
    }
  }

  function showEcuHistory() {
    const container = element('psa-ecu-history-list');
    container.replaceChildren();
    if (!selectedVariant || !currentModel() || !element('psa-ecu-history').open) return;
    const ecu = currentEcu();
    const link = currentModelLink();
    let readings;
    try {
      readings = listReadings(localStorage);
    } catch {
      status('psa-ecu-history-status', 'Browser storage is unavailable.');
      return;
    }
    const snapshots = readings.filter((reading) => reading.modeId === 'PSA' && reading.explanations?.length &&
      reading.vehicle === vehiclePicker.value &&
      (reading.variantId ? reading.variantId === selectedVariant.id : reading.variant === selectedVariant.label) &&
      (reading.modelKey ? reading.modelKey === link.key : reading.model === link.name &&
        reading.ecu === ecu.name + ' (' + ecu.id + ')'));
    status('psa-ecu-history-status', snapshots.length ? '' : 'Save a parameter reading to see it here.');
    for (const reading of snapshots) {
      dataDetails(container, new Date(reading.time).toLocaleString(), reading.rows, renderValues);
    }
  }

  function renderModelOverview() {
    const ecu = currentEcu();
    const model = currentModel();
    const link = currentModelLink();
    const result = results.get(ecu?.id);
    const identity = currentIdentity();
    const matchedModel = identifiedPsaModelKey(identity);
    const matchesSelection = matchedModel === modelPicker.value;
    const rows = [];
    if (ecu) rows.push({ label: 'Technical name', value: ecu.id });
    if (model && link) rows.push(
      { label: 'ECU model', value: link.name },
      { label: 'Protocol', value: model.protocol },
      { label: link.nodeRequestId ? 'Model definition CAN IDs' : 'Request → response',
        value: '$' + model.requestId + ' → $' + model.responseId },
    );
    if (model?.kwpSession) rows.push({ label: 'KWP session', value: model.kwpSession });
    if (model?.extendedAddress) rows.push({ label: 'CAN extended address', value: '$' + model.extendedAddress });
    const profile = result?.connectionProfiles?.[modelPicker.value];
    if (profile) rows.push({ label: 'Successful connection', value: psaConnectionLabel(profile) });
    for (const attempt of result?.scenarios || []) {
      rows.push({
        label: psaConnectionLabel(attempt) + ' · $' + attempt.request,
        value: [scanStateLabels[attempt.state] || attempt.state,
          attempt.rejected === undefined ? '' : 'NRC $' + attempt.rejected.toString(16).toUpperCase().padStart(2, '0'),
          attempt.error].filter(Boolean).join(' · '),
      });
    }
    if (matchesSelection && identity?.confidence === 'high') rows.push(
      { label: 'Identification confidence', value: 'High · reference matched the selected vehicle profile' },
      { label: 'Software variant', value: identity.variant },
      { label: 'Variant identification reference', value: identity.reference + ' · $' + identity.request },
    );
    else if (result?.state === 'detected') {
      const description = matchesSelection ? 'Model confirmed · software variant unresolved' :
        matchedModel ? 'A different model matched the scan reference' :
        identity?.confidence === 'ambiguous' ? 'Ambiguous · several models match the scan reference' :
        identity?.confidence === 'unmatched' ? 'Unconfirmed · reference absent from the selected vehicle profile' :
        'Unconfirmed · the ECU responded';
      rows.push({ label: 'Identification confidence', value: description });
      if (matchesSelection && identity?.modelMatch) rows.push({
        label: 'Matched equipment reference', value: identity.modelMatch.reference + ' · $' + identity.modelMatch.request,
      });
      for (const { key, reference, request } of identity?.references || []) {
        if (key === modelPicker.value) rows.push({ label: 'Reported reference', value: reference + ' · $' + request });
      }
    }
    for (const { request, data } of result?.replies || []) {
      const sessionPrefix = request === '10C0' ? '50 C0' : request === '81' ? 'C1' : request === '1003' ? '50 03' : '';
      rows.push({ label: (sessionPrefix ? 'Session reply $' : 'Identification $') + request,
        value: [sessionPrefix, formatHex(data)].filter(Boolean).join(' ') });
    }
    if (result?.state === 'rejected') {
      rows.push({ label: 'Negative response code', value: '$' + result.rejected.toString(16).toUpperCase().padStart(2, '0') });
    }
    if (link?.nodeRequestId) rows.push({ label: 'Node table CAN IDs', value: '$' + link.nodeRequestId + ' → $' + link.nodeResponseId });
    if (model?.identificationOnly) rows.push({ label: 'Availability', value: 'Scan identification only' });
    else if (link?.nodeRequestId) rows.push({ label: 'Availability', value: 'Offline definition · CAN addresses conflict' });
    renderValues(element('psa-identification'), rows);
    renderValues(element('psa-references'), referenceRows.get(modelPicker.value));
  }

  function showEcu() {
    const ecu = currentEcu();
    ecuTitle.hidden = !ecu;
    element('psa-ecu-details').hidden = !ecu;
    element('psa-model-field').hidden = true;
    status('psa-retry-status', '');
    if (!ecu) {
      modelPicker.replaceChildren();
      element('psa-ecu-info').textContent = '';
      status('psa-ecu-response', '');
      renderValues(element('psa-identification'));
      showModel();
      return;
    }
    ecuTitle.textContent = ecu.name;
    const result = results.get(ecu.id);
    const metadata = [
      ecu.networks.join(', '),
      ecu.optional ? 'Optional equipment' : '',
      ecu.modelNames.length ? 'Catalog models ' + ecu.modelNames.join(', ') : '',
    ].filter(Boolean);
    element('psa-ecu-info').textContent = metadata.join(' · ');
    status('psa-ecu-response', result ? currentStatus(ecu) : '',
      result?.state === 'detected' && verifiedEcus.has(ecu.id) ? 'ready' : 'idle');

    const selection = modelPicker.value;
    modelPicker.replaceChildren();
    const liveModels = result?.state === 'detected' && verifiedEcus.has(ecu.id)
      ? ecu.models.filter(({ key }) => result.modelKeys.includes(key)) : ecu.models;
    const eligible = [...liveModels, ...(ecu.referenceModels || [])];
    modelPicker.add(new Option('Choose an ECU definition', ''));
    for (const model of eligible) {
      const definition = psaModelForRoute(catalog.models[model.key], model);
      const label = definition.identificationOnly ? 'Scan identification only' :
        model.nodeRequestId ? 'Offline definition' : definition.protocol;
      modelPicker.add(new Option(model.name + ' · ' + label, model.key));
    }
    const matchedModel = identifiedPsaModelKey(result?.identity);
    if (eligible.some(({ key }) => key === matchedModel)) modelPicker.value = matchedModel;
    else if (eligible.length === 1) modelPicker.value = eligible[0].key;
    else if (eligible.some(({ key }) => key === selection)) modelPicker.value = selection;
    element('psa-model-field').hidden = eligible.length < 2;
    showModel();
  }

  function reset() {
    results.clear();
    referenceRows.clear();
    verifiedEcus.clear();
    resultFilter = 'detected';
    responderList.replaceChildren();
    element('psa-responding').hidden = true;
    if (!selectedVariant) return;
    if (selectedVariant.scanAvailable) ecuPicker.selectedIndex = -1;
    for (const ecu of selectedVariant.ecus) {
      catalogRows.get(ecu.id).textContent = currentStatus(ecu);
    }
    status('psa-status', '');
    showEcu();
  }

  function disconnectSession() {
    verifiedEcus.clear();
    dtcsRead = false;
    previousConnection = true;
    hideConfirmation();
    if (selectedVariant) {
      for (const ecu of selectedVariant.ecus) catalogRows.get(ecu.id).textContent = currentStatus(ecu);
      const ecu = currentEcu();
      if (ecu && results.get(ecu.id)?.state === 'detected') status('psa-ecu-response', currentStatus(ecu));
      renderScanResults();
    }
  }

  function renderScanResults() {
    element('psa-responding').hidden = !results.size;
    responderList.replaceChildren();
    const labels = { detected: 'Responded', rejected: 'Rejected', 'no-reply': 'No reply', invalid: 'Invalid reply' };
    const counts = { detected: 0, rejected: 0, 'no-reply': 0, invalid: 0 };
    for (const [id, result] of results) {
      counts[result.state]++;
      if (result.state !== resultFilter) continue;
      const ecu = selectedVariant.ecus.find(ecu => ecu.id === id);
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.ecu = id;
      button.disabled = busy;
      const identities = new Map();
      for (const identity of [result.identity, ...(result.scenarios || []).map(attempt => attempt.identity)]) {
        const key = identifiedPsaModelKey(identity);
        if (key) identities.set(key, identity.variant);
      }
      const matchedModels = ecu.models.flatMap(({ key, name }) =>
        identities.has(key) ? [[name, identities.get(key)].filter(Boolean).join(' · ')] : []);
      button.textContent = [ecu.name, ...matchedModels,
        ...(result.state === 'detected' ? [currentStatus(ecu)] : [])].join(' · ');
      item.append(button);
      responderList.append(item);
    }
    for (const button of resultFilters.querySelectorAll('button')) {
      const state = button.dataset.state;
      button.textContent = labels[state] + ' · ' + counts[state];
      button.setAttribute('aria-pressed', String(resultFilter === state));
      button.hidden = state === 'invalid' && !counts.invalid && resultFilter !== state;
    }
    status('psa-filter-status', responderList.children.length ? '' : 'No results in this group.');
  }

  function storeScanResult(ecu, result) {
    for (const { key } of ecu.models) referenceRows.delete(key);
    results.set(ecu.id, { ...result, lastSeen: Date.now() });
    verifiedEcus.add(ecu.id);
    catalogRows.get(ecu.id).textContent = currentStatus(ecu);
    if (result.state === 'detected' || result.state === 'rejected') reportVehicleReply();
    renderScanResults();
  }

  function selectVariant() {
    try {
      localStorage.setItem(selectionKey, JSON.stringify({ vehicle: vehiclePicker.value, variant: variantPicker.value }));
    } catch {
      // Browsing the catalog also works when browser storage is unavailable.
    }
    const vehicle = catalog.vehicles.find(({ code }) => code === vehiclePicker.value);
    selectedVariant = vehicle?.variants.find(({ id }) => id === variantPicker.value);
    refreshScanReuse();
    pendingScan = undefined;
    element('psa-scan-save-actions').hidden = true;
    progress.hidden = true;
    status('psa-scan-save-status', '');
    if (!selectedVariant) {
      results.clear();
      element('psa-vehicle-data').hidden = true;
      update(connected, busy);
      return;
    }
    const pinout = diagnosticPinout(vehicle.code, selectedVariant);
    element('psa-pinout').textContent = pinout.text;
    const reference = element('psa-pinout-source');
    reference.hidden = !pinout.source;
    if (pinout.source) reference.href = pinout.source;
    else reference.removeAttribute('href');
    ecuPicker.replaceChildren();
    catalogRows.clear();
    const list = element('psa-ecu-list');
    list.replaceChildren();
    for (const ecu of selectedVariant.ecus) {
      const name = ecu.name + ' (' + ecu.id + ')';
      ecuPicker.add(new Option(name, ecu.id));
      const item = document.createElement('div');
      const label = document.createElement('dt');
      const value = document.createElement('dd');
      label.textContent = name;
      item.append(label, value);
      list.append(item);
      catalogRows.set(ecu.id, value);
    }
    const hasInventory = selectedVariant.ecus.length > 0;
    element('psa-ecu-catalog').hidden = !hasInventory;
    element('psa-ecu-selection').hidden = !hasInventory;
    element('psa-empty-catalog').hidden = hasInventory;
    element('psa-scan-options').hidden = !selectedVariant.scanAvailable;
    const architecture = selectedVariant.architecture === 'none' ?
      'Architecture unavailable' : selectedVariant.architecture;
    element('psa-profile').textContent = [architecture, selectedVariant.years,
      selectedVariant.scanAvailable ? 'Scan available' : 'Catalog only'].filter(Boolean).join(' · ');
    element('psa-vehicle-data').hidden = false;
    reset();
  }

  function selectVehicle(savedVariant = '') {
    const vehicle = catalog.vehicles.find(({ code }) => code === vehiclePicker.value);
    const aliases = vehicle?.aliases.filter((name) => name !== vehicle.name) || [];
    element('psa-aliases').textContent = aliases.length ? 'Also listed as ' + aliases.join(', ') : '';
    variantPicker.replaceChildren();
    if (!vehicle || vehicle.variants.length > 1) {
      variantPicker.add(new Option('Choose a vehicle variant', ''));
    }
    for (const variant of vehicle?.variants || []) {
      const availability = variant.scanAvailable ? 'Scan available' : 'Catalog only';
      variantPicker.add(new Option([variant.label, variant.years, availability].filter(Boolean).join(' · '), variant.id));
    }
    if (vehicle?.variants.some(({ id }) => id === savedVariant)) variantPicker.value = savedVariant;
    selectVariant();
  }

  function showVehicles(preferred = vehiclePicker.value) {
    const query = searchText(vehicleSearch.value).trim().split(/\s+/).filter(Boolean);
    const matchesQuery = (text) => {
      const searchable = searchText(text);
      return query.every((word) => searchable.includes(word));
    };
    const matches = catalog.vehicles.filter(({ code, name, aliases, projectCodes }) => {
      return matchesQuery([code, name, ...aliases, ...projectCodes].join(' '));
    });
    vehiclePicker.replaceChildren(new Option('Choose a vehicle', ''));
    for (const { code, name, aliases } of matches) {
      const label = matchesQuery(name) ? name : aliases.find(matchesQuery) || name;
      vehiclePicker.add(new Option(label + ' · ' + code, code));
    }
    if (preferred && !matches.some(({ code }) => code === preferred)) {
      const selected = catalog.vehicles.find(({ code }) => code === preferred);
      if (selected) vehiclePicker.add(new Option(selected.name + ' · Current selection', selected.code));
    }
    if (Array.from(vehiclePicker.options).some(({ value }) => value === preferred)) {
      vehiclePicker.value = preferred;
    }
    status('psa-vehicle-matches', query.length ? matches.length +
      (matches.length === 1 ? ' matching vehicle group' : ' matching vehicle groups') : '');
  }

  async function loadCatalog() {
    if (!section.open || catalog || loading) return;
    loading = true;
    status('psa-source-status', 'Loading the PSA-RE vehicle catalog…');
    try {
      const response = await fetch(new URL('./psa/catalog.json', import.meta.url));
      if (!response.ok) throw new Error('Catalog unavailable');
      const data = await response.json();
      catalog = data;
      element('psa-upstream').href = 'https://github.com/prototux/PSA-RE/tree/' + catalog.revision;
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem(selectionKey));
      } catch {
        // An unavailable store or invalid entry leaves the vehicle picker at its default.
      }
      showVehicles(saved?.vehicle);
      selectVehicle(saved?.variant);
      element('psa-controls').hidden = false;
      status('psa-source-status', '');
    } catch {
      vehiclePicker.replaceChildren();
      catalog = undefined;
      status('psa-source-status', 'The PSA-RE catalog could not load. Close and reopen PSA Diagnostics to retry.', 'error');
    } finally {
      loading = false;
    }
  }

  section.addEventListener('toggle', loadCatalog);
  vehicleSearch.addEventListener('input', () => showVehicles());
  vehiclePicker.addEventListener('change', () => selectVehicle());
  variantPicker.addEventListener('change', selectVariant);
  ecuPicker.addEventListener('change', openEcu);
  modelPicker.addEventListener('change', showModel);
  element('psa-definition-details').addEventListener('toggle', () => {
    if (element('psa-definition-details').open && !element('psa-definition-list').children.length) showDefinitions();
  });
  element('psa-ecu-history').addEventListener('toggle', showEcuHistory);
  element('psa-download-exchange').addEventListener('click', () => downloadFile(rawExchangeFile(pendingReading)));
  captureForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const model = currentModel();
    const request = element('psa-capture-request').value;
    const response = element('psa-capture-response').value;
    try {
      const decoded = decodePsaReply(model, request, response, captureVariant);
      renderPsaExplanations(captureResults, [{
        ...decoded, revision: catalog.revision, fields: decoded.fields ? explanationFields(decoded) : [],
      }], renderValues);
      if (decoded.request === model.identification?.request) {
        const key = modelPicker.value;
        const identity = decoded.data ? correlatePsaIdentity([{ key }], catalog.models, [decoded], currentProject()) : null;
        captureVariant = identity?.variant;
        status('psa-capture-status', captureVariant ?
          'Captured reference ' + identity.reference + ' matches ' + captureVariant + ' for this profile.' :
          'The capture did not establish a variant for the selected profile.');
      } else {
        status('psa-capture-status', decodingLabels[decoded.status]);
      }
      captureResults.firstElementChild.open = true;
    } catch (error) {
      captureResults.replaceChildren();
      status('psa-capture-status', error.message, 'error');
    }
  });
  resultFilters.addEventListener('click', ({ target }) => {
    const button = target.closest('button[data-state]');
    if (!button) return;
    resultFilter = button.dataset.state;
    renderScanResults();
  });

  scanButton.addEventListener('click', () => {
    if (scanButton.disabled) return;
    reset();
    const variant = selectedVariant;
    const project = currentProject();
    const total = variant.ecus.filter(({ models }) => models.length).length;
    const report = {
      vehicle: vehiclePicker.value, variant: variant.label, variantId: variant.id,
      adapter: element('adapter-id').textContent, firmware: element('firmware').textContent,
      includeFaults: includeFaults.checked, scanMode: 'variable', total, ecus: [], time: Date.now(),
    };
    pendingScan = undefined;
    element('psa-scan-save-actions').hidden = true;
    status('psa-scan-save-status', '');
    stopRequested = false;
    scanning = true;
    stopScan.hidden = false;
    stopScan.disabled = false;
    progress.max = total;
    progress.value = 0;
    progress.hidden = false;
    runOperation('psa-status', 'Scanning ECUs…', async (session) => {
      status('psa-status', 'Scanning ECUs · ' + scanSummary(report));
      const traced = traceSession(session, { timestamped: true });
      let nextExchange = 0;
      let outcome = 'interrupted';
      try {
        await scanPsaEcus(traced, variant, catalog.models, (id, result) => {
          const ecu = variant.ecus.find(ecu => ecu.id === id);
          report.ecus.push({ id, name: ecu.name, ...result, exchangeStart: nextExchange, exchangeEnd: traced.exchanges.length });
          nextExchange = traced.exchanges.length;
          if (!connected) return;
          storeScanResult(ecu, result);
          progress.value = report.ecus.length;
          status('psa-status', (stopRequested ? 'Stopping · ' : '') + scanSummary(report));
        }, { shouldStop: () => stopRequested, includeFaults: report.includeFaults, project,
          scanMode: report.scanMode });
        outcome = report.ecus.length === total ? 'complete' : 'stopped';
        if (connected) {
          showEcu();
          status('psa-status', (outcome === 'stopped' ? 'Stopped · ' : 'Scan complete · ') + scanSummary(report), 'ready');
        }
      } catch (error) {
        report.error = error.message;
        if (connected) showEcu();
        status('psa-status', 'Scan interrupted · ' + scanSummary(report) + '. ' + report.error, 'error');
      } finally {
        scanning = false;
        stopScan.hidden = true;
        if (traced.exchanges.length) {
          pendingScan = makePsaScan({ ...report, outcome, exchanges: traced.exchanges });
          if (pendingScan && outcome === 'complete') {
            try {
              saveReusablePsaScan(localStorage, pendingScan);
              onReusableScanSaved();
            } catch {
              // Keep the live result available when browser storage is full or unavailable.
            }
          }
          saveScan.disabled = false;
          downloadScan.hidden = !pendingScan;
          element('psa-scan-save-actions').hidden = !pendingScan;
        }
      }
      return pendingScan;
    });
  });

  reuseButton.addEventListener('click', () => {
    if (reuseButton.disabled) return;
    reset();
    for (const ecu of selectedVariant.ecus) {
      if (!ecu.models.length || !lastScan.ids.includes(ecu.id)) continue;
      results.set(ecu.id, { state: 'detected', modelKeys: [], lastSeen: lastScan.time });
      catalogRows.get(ecu.id).textContent = currentStatus(ecu);
    }
    progress.hidden = true;
    renderScanResults();
    status('psa-status', results.size ? 'Last seen ' + scanDate.format(lastScan.time) +
      ' · Open an ECU to verify it on this connection.' : 'The last scan has no responders in the current catalog.');
    update(connected, busy);
  });

  function openEcu() {
    showEcu();
    if (results.get(ecuPicker.value)?.state === 'detected' && !verifiedEcus.has(ecuPicker.value)) retryEcu();
  }

  responderList.addEventListener('click', ({ target }) => {
    const id = target.closest('button[data-ecu]')?.dataset.ecu;
    if (!id || busy) return;
    ecuPicker.value = id;
    openEcu();
    if (results.get(id)?.state === 'rejected') element('psa-ecu-details').open = true;
    ecuTitle.focus();
    ecuTitle.scrollIntoView({ block: 'start' });
  });

  function retryEcu() {
    if (retryButton.disabled) return;
    const ecu = currentEcu();
    const verifyingPreviousResult = results.get(ecu.id)?.state === 'detected' && !verifiedEcus.has(ecu.id);
    runOperation('psa-retry-status', 'Checking ' + ecu.name + '…', async (session) => {
      await scanPsaEcus(session, { ecus: [ecu] }, catalog.models, (_, result) => {
        if (!connected) return;
        resultFilter = result.state;
        storeScanResult(ecu, result);
        if (verifyingPreviousResult) modelPicker.value = '';
        showEcu();
        status('psa-retry-status', result.state === 'detected' ? '' : scanStateLabels[result.state]);
      }, { project: currentProject() });
    });
  }
  retryButton.addEventListener('click', retryEcu);

  stopScan.addEventListener('click', () => {
    if (!scanning || stopRequested) return;
    stopRequested = true;
    stopScan.disabled = true;
    status('psa-status', 'Stopping after the current ECU…');
  });

  saveScan.addEventListener('click', () => {
    if (pendingScan && persistReading(pendingScan, 'psa-scan-save-status')) saveScan.disabled = true;
  });
  downloadScan.addEventListener('click', () => downloadFile(rawExchangeFile(pendingScan)));

  function runParameterRead(ids, group) {
    const model = currentModel();
    const identifying = group === 'identification';
    const records = group === 'configuration' ? 'configuration records' : 'parameters';
    hideConfirmation();
    runOperation('psa-read-status', identifying ? 'Reading ECU identification…' :
      'Reading ' + ids.length + ' selected ' + records + '…', async (session) => {
      markLastReading();
      const traced = traceSession(session, { timestamped: true });
      const batch = await readPsaParameters(traced, model, ids, (done, total) => {
        if (connected) status('psa-read-status', 'Checked ' + done + ' of ' + total + ' requests…');
      }, verifiedVariant());
      if (!connected) return;
      clearResult();
      const rows = batch.flatMap(({ parameter, rows, error, explanation }) => {
        const id = '$' + parameter.id;
        if (error) return [{ label: id + ' · ' + parameter.name, value: error }];
        const values = explanation.fields.length ? rows.slice(0, -1) : rows;
        return values.map(({ label, value }) => ({ label: id + ' · ' + label, value }));
      });
      const explanations = batch.map(({ explanation, decoded }) => ({
        ...explanation, revision: catalog.revision, fields: decoded ? explanationFields(decoded) : [],
      }));
      const references = new Map((referenceRows.get(modelPicker.value) || []).map((row) => [row.label, row]));
      for (const { parameter, decoded } of batch) {
        for (const field of decoded?.fields || []) {
          if (!['decoded', 'raw'].includes(field.status)) continue;
          if (Object.hasOwn(referenceLabels, field.key)) {
            const label = referenceLabels[field.key] + ' · $' + parameter.id;
            references.set(label, { label, value: field.value });
          }
        }
      }
      referenceRows.set(modelPicker.value, [...references.values()]);
      renderModelOverview();
      const successes = batch.filter(({ rows }) => rows).length;
      if (successes) showSnapshot(rows, traced.exchanges, explanations);
      else {
        renderValues(element('psa-values'), rows);
        renderPsaExplanations(element('psa-explanations'), explanations, renderValues);
        showRawReplies(traced.exchanges);
        readTime = Date.now();
        renderReadTime('psa-read-time', readTime, 'Attempted at');
      }
      if (identifying) {
        const decoded = explanations.some(({ fields }) => fields?.length);
        const matched = currentEcu().models.find(({ key }) => key === modelPicker.value);
        status('psa-read-status', decoded ? 'Identification data decoded with the ' + matched.name + ' profile.' :
          'Identification fields could not be decoded. Open the response details.', decoded ? 'ready' : 'idle');
      } else {
        status('psa-read-status', successes + ' of ' + batch.length + ' ' + records + ' read.',
          successes === batch.length ? 'ready' : 'idle');
      }
      return pendingReading;
    });
  }

  identifyButton.addEventListener('click', () => {
    if (!identifyButton.disabled) runParameterRead(ecuIdentificationIds(currentModel(), verifiedVariant()), 'identification');
  });

  dtcButton.addEventListener('click', () => {
    if (dtcButton.disabled) return;
    const model = currentModel();
    dtcsRead = false;
    hideConfirmation();
    runOperation('psa-read-status', 'Reading ECU trouble codes…', async (session) => {
      markLastReading();
      const traced = traceSession(session);
      const faults = await readPsaDtcs(traced, model);
      if (!connected) return;
      clearResult();
      dtcsRead = true;
      showFaults(faults, traced.exchanges);
      status('psa-read-status', faults.length ? 'Trouble-code read complete.' : 'No matching DTCs returned.', 'ready');
      return pendingReading;
    });
  });

  clearButton.addEventListener('click', () => {
    if (clearButton.disabled) return;
    const ecu = currentEcu();
    const model = ecu.models.find(({ key }) => key === modelPicker.value);
    element('psa-clear-target').textContent = 'Clear DTCs in ' + ecu.name + ' (' + ecu.id + ') · ' + model.name + '?';
    element('psa-clear-confirmation').hidden = false;
    cancelClear.focus();
  });

  cancelClear.addEventListener('click', () => {
    hideConfirmation();
    clearButton.focus();
  });

  confirmClear.addEventListener('click', () => {
    if (confirmClear.disabled || element('psa-clear-confirmation').hidden) return;
    const model = currentModel();
    dtcsRead = false;
    hideConfirmation();
    runOperation('psa-read-status', 'Checking the selected ECU and clearing DTCs…', async (session) => {
      markLastReading();
      const traced = traceSession(session);
      let result;
      try {
        result = await clearPsaDtcs(traced, model);
      } catch (error) {
        if (!connected) status('psa-status', 'The DTC clear could not be verified. Reconnect and read the ECU again.', 'error');
        throw error;
      }
      if (!connected) return;
      if (result.faults) {
        clearResult();
        dtcsRead = true;
        showFaults(result.faults, traced.exchanges);
      }
      const outcome = result.state === 'acknowledged' ? 'ECU acknowledged the clear.' :
        result.state === 'rejected' ? 'ECU rejected the clear (' + result.reason + ').' : 'Clear acknowledgement unconfirmed.';
      const followup = !result.faults ? 'Follow-up read failed.' : result.faults.length ?
        result.faults.length + ' matching DTCs on the follow-up read.' : 'No matching DTCs on the follow-up read.';
      status('psa-read-status', outcome + ' ' + followup,
        result.state === 'acknowledged' && result.faults ? 'ready' : 'error');
      return result.faults ? pendingReading : undefined;
    });
  });

  saveButton.addEventListener('click', () => {
    if (pendingReading && !saveButton.disabled && persistReading(pendingReading, 'psa-save-status')) {
      saveButton.disabled = true;
    }
  });

  function traceContext(includeEcu) {
    const context = { vehicle: vehiclePicker.value, variant: variantPicker.value };
    if (!includeEcu) {
      context.scanMode = 'variable';
      context.scanRouteVersion = psaScanRouteVersion;
    }
    if (includeEcu && ecuPicker.value) context.ecu = ecuPicker.value;
    if (includeEcu && modelPicker.value) context.model = modelPicker.value;
    return context;
  }

  return { update, disconnectSession, traceContext, showEcuHistory, refreshScanReuse };
}
