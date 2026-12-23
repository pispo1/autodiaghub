import { deleteReusablePsaScan, failingFaultSummary, faultCodeGroups, faultExchangeText, latestReusablePsaScan, listReadings, makePsaDtcBatch, makePsaLiveReading, makePsaReading, makePsaScan, rawExchangeFile,
  psaModuleName, respondingModules, saveReusablePsaScan, scanFaultRead, scanStateLabels, scanSummary, traceSession, variantCheckStatus } from './history.mjs';
import { psaReportFile } from './psa-report.mjs';
import { addVehicleProfile, dashboardPreset, deleteVehicleProfile, listVehicleProfiles, readVehicleSelection, renameVehicleProfile, saveDashboardPreset,
  vehicleProfileMetadata, vehicleSelectionKey } from './vehicle-profiles.mjs';
import { availablePsaParameters, clearPsaDtcs, ecuIdentificationIds, faultRows, formatHex, readPsaDtcBatch,
  readPsaDtcs, readPsaParameters, retryPsaIdentification, scanPsaEcus, psaConnectionLabel, psaIdentificationRetryTarget,
  psaDtcReadModel, psaModelForRoute, psaScanRouteVersion } from './psa.mjs';
import { correlatePsaIdentity, decodePsaReply, definitionPath, identifiedPsaModelKey, parameterLayout } from './psa-decode.mjs';

const searchText = (value) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const architecturePinoutSource = 'https://github.com/ludwig-v/arduino-psa-diag#pinout';
const readableHex = (payload) => payload.match(/../g)?.join(' ') || payload;
const isConfiguration = ({ kind }) => kind === 'config';

export function appendFaultSummary(container, text) {
  const summary = failingFaultSummary(text);
  if (!summary) {
    if (text != null) container.append(text);
    return;
  }
  const failing = document.createElement('strong');
  failing.className = 'fault-count-failing';
  failing.textContent = summary[0];
  container.append(failing, summary[1]);
}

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
  if (vehicleCode === 'B0') {
    return {
      text: 'The B0 diesel engine scan uses the diagnostic CAN pair on pins 6 (CAN High) and 14 (CAN Low). Confirm the wiring for your vehicle.',
      source: 'https://jdmfsm.info/Auto/Japan/Toyota/Aygo/AB10%20Aygo%20%282005-2014%29/2005-2012%20Aygo%20KGB10%20WNB10%20Wiring%20Diagram%20Europe%20%28EM05J4E%29/ewd/contents/overall/pdf/3.pdf',
    };
  }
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

export function mountPsaView({ element, status, renderValues, runOperation, persistReading, downloadFile, reportVehicleReply, renderReadTime, onHistoryChanged }) {
  const section = element('psa-section');
  const workspaceNav = element('psa-workspace-tabs');
  const workspaceTabs = [...workspaceNav.querySelectorAll('[role="tab"]')];
  const vehicleTab = element('psa-tab-vehicle');
  const scanTab = element('psa-tab-scan');
  const ecuTab = element('psa-tab-ecu');
  const dashboardTab = element('psa-tab-dashboard');
  let activeTab = vehicleTab;
  const vehiclePicker = element('psa-vehicle');
  const vehicleSearch = element('psa-vehicle-search');
  const variantPicker = element('psa-variant');
  const vehicleProfilePicker = element('psa-vehicle-profile');
  const vehicleProfileName = element('psa-vehicle-profile-name');
  const saveVehicleProfile = element('psa-save-vehicle-profile');
  const renameProfileButton = element('psa-rename-vehicle-profile');
  const deleteProfileButton = element('psa-delete-vehicle-profile');
  const dashboard = element('psa-dashboard');
  const dashboardPins = element('psa-dashboard-pins');
  const dashboardRead = element('psa-dashboard-read');
  const dashboardLive = element('psa-dashboard-live');
  const dashboardSave = element('psa-dashboard-save');
  const ecuPicker = element('psa-ecu');
  const modelPicker = element('psa-model');
  const scanButton = element('psa-scan');
  const reuseButton = element('psa-reuse-scan');
  const retryUnverifiedButton = element('psa-retry-unverified');
  const includeFaults = element('psa-include-faults');
  const stopScan = element('psa-stop-scan');
  const progress = element('psa-progress');
  const responderList = element('psa-responders');
  const resultFilters = element('psa-result-filters');
  const retryButton = element('psa-retry');
  const retryIdentificationButton = element('psa-retry-identification');
  const ecuTitle = element('psa-ecu-title');
  const saveScan = element('psa-save-scan');
  const downloadScan = element('psa-download-scan');
  const identifyButton = element('psa-identify');
  const dtcButton = element('psa-read-dtcs');
  const dtcBatchPanel = element('psa-dtc-batch');
  const scanFaults = element('psa-scan-faults');
  const dtcBatchField = element('psa-dtc-batch-targets');
  const dtcBatchList = element('psa-dtc-batch-list');
  const readDtcBatchButton = element('psa-dtc-batch-read');
  const readScannedDtcButtons = [element('psa-read-scanned-dtcs'), element('psa-dashboard-dtcs')];
  const saveDtcBatchButton = element('psa-dtc-batch-save');
  const clearButton = element('psa-clear-dtcs');
  const confirmClear = element('psa-confirm-clear');
  const cancelClear = element('psa-cancel-clear');
  const saveButton = element('psa-save');
  const captureForm = element('psa-capture-form');
  const captureResults = element('psa-capture-results');
  const referenceRows = new Map();
  const results = new Map();
  const liveFaultCounts = new Map();
  const faultCountKey = (ecuId, route) => JSON.stringify([ecuId, route]);
  const verifiedEcus = new Set();
  const selectedDtcTargets = new Set();
  const catalogRows = new Map();
  let catalog;
  let selectedVariant;
  let profiles = [];
  let activeProfile;
  let pins = [];
  let pendingDashboard;
  let dashboardTimer;
  let liveDashboard = false;
  let connected = false;
  let busy = false;
  let loading = false;
  let pendingReading;
  let pendingScan;
  let pendingDtcBatch;
  let readingScannedDtcs = false;
  let lastScan;
  let scanning = false;
  let stopRequested = false;
  let dtcsRead = false;
  let readTime;
  let previousConnection = false;
  let resultFilter = 'detected';
  let captureVariant;
  const scanDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const dashboardDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
  const parameterPicker = mountReadPicker({
    details: 'psa-parameter-details', field: 'psa-parameter-field', search: 'psa-parameter-search',
    list: 'psa-parameters', count: 'psa-parameter-count', selected: 'psa-selected-count',
    clear: 'psa-clear-selection', read: 'psa-read-parameter', readAll: 'psa-read-all-parameters',
  }, 'parameters');
  const configPicker = mountReadPicker({
    details: 'psa-config-details', field: 'psa-config-field', search: 'psa-config-search',
    list: 'psa-config-items', count: 'psa-config-count', selected: 'psa-config-selected',
    clear: 'psa-config-clear', read: 'psa-read-config', readAll: 'psa-read-all-config',
  }, 'configuration');

  function showWorkspace(tab, scroll = false) {
    if (tab.disabled || tab === activeTab) return;
    const controls = element('psa-controls');
    const scrolled = controls.getBoundingClientRect().top + 1 < workspaceNav.getBoundingClientRect().top;
    if (activeTab === dashboardTab) {
      stopDashboard();
      updateDashboardControls();
    }
    activeTab = tab;
    for (const button of workspaceTabs) {
      const selected = button === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      element(button.getAttribute('aria-controls')).hidden = !selected;
    }
    if (scroll && scrolled) controls.scrollIntoView({ block: 'start' });
  }

  workspaceNav.addEventListener('click', ({ target }) => {
    const tab = target.closest('[role="tab"]');
    if (tab) showWorkspace(tab, true);
  });
  workspaceNav.addEventListener('keydown', (event) => {
    const enabled = workspaceTabs.filter(tab => !tab.disabled);
    const current = enabled.indexOf(event.target);
    if (current < 0) return;
    const last = enabled.length - 1;
    const next = { ArrowLeft: current ? current - 1 : last, ArrowRight: current === last ? 0 : current + 1,
      Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    showWorkspace(enabled[next], true);
    enabled[next].focus({ preventScroll: true });
  });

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

  function modelForEcu(ecu, key) {
    const link = ecu.models.find(item => item.key === key);
    return link && psaModelForRoute(catalog.models[key], link);
  }

  function currentDtcModel() {
    const ecu = currentEcu();
    if (!ecu || !verifiedEcus.has(ecu.id) || !modelPicker.value) return;
    const result = results.get(ecu.id);
    if (!result) return;
    const module = respondingModules(result).find(item =>
      item.modelKey === modelPicker.value || (!item.identified && item.candidates.includes(modelPicker.value)));
    if (module) return psaDtcReadModel(module, result, key => modelForEcu(ecu, key));
  }

  function hasFaultReadRoute(ecu) {
    return ecu.models.some(({ key }) => modelForEcu(ecu, key)?.readDtcs);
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

  function unverifiedResponders() {
    return selectedVariant?.ecus.filter(({ id, models }) => models.length &&
      results.get(id)?.state === 'detected' && !verifiedEcus.has(id)) || [];
  }

  function parameterReadStatus(ecu, canProbe, verified) {
    if (!ecu) return '';
    const model = currentModel();
    if (model?.identificationOnly) return model.readDtcs ?
      'This route supports identification and fault-code reads.' : 'This route supports ECU identification only.';
    if (!canProbe) return 'This ECU has no supported live diagnostic route.';
    if (!connected) return 'Connect the adapter to read parameters.';
    if (!verified) return 'Select ' + retryButton.textContent + ' to check whether live reads are available.';
    if (!model) return 'Choose an ECU model to see its readable parameters.';
    if (!canRead()) return model.requiresIdentification ? 'Identify the software variant before reading parameters.' :
      'Choose a model that responded on this connection to read its parameters.';
    return parameterPicker.hasParameters() ? '' : 'No readable live parameters for this ECU model.';
  }

  function update(isConnected, isBusy) {
    connected = isConnected;
    busy = isBusy;
    scanButton.disabled = !connected || busy || !selectedVariant?.scanAvailable;
    scanButton.textContent = lastScan || results.size ? 'Force full rescan' : 'Scan ECUs';
    reuseButton.hidden = !lastScan?.ids.length;
    reuseButton.disabled = busy || reuseButton.hidden || verifiedEcus.size > 0;
    const remaining = unverifiedResponders().length;
    retryUnverifiedButton.hidden = remaining === 0;
    retryUnverifiedButton.disabled = !connected || busy || retryUnverifiedButton.hidden;
    retryUnverifiedButton.textContent = remaining ? 'Retry unverified ECUs (' + remaining + ')' : 'Retry unverified ECUs';
    parameterPicker.update();
    configPicker.update();
    renderDtcBatchTargets();
    updateDashboardControls();
    vehicleProfilePicker.disabled = busy;
    vehicleProfileName.disabled = busy;
    saveVehicleProfile.disabled = busy || !selectedVariant;
    for (const button of [renameProfileButton, deleteProfileButton]) {
      button.hidden = !activeProfile;
      button.disabled = busy || !activeProfile;
    }
    const ecu = currentEcu();
    const result = results.get(ecu?.id);
    const checked = verifiedEcus.has(ecu?.id);
    const verified = checked && result?.state === 'detected';
    const canProbe = selectedVariant?.scanAvailable && ecu?.models.length > 0;
    retryButton.hidden = !canProbe || verified;
    retryButton.disabled = !connected || busy || retryButton.hidden;
    retryButton.textContent = checked ? 'Retry this ECU' : 'Verify this ECU';
    status('psa-parameter-status', parameterReadStatus(ecu, canProbe, verified));
    retryIdentificationButton.hidden = !verifiedEcus.has(ecuPicker.value) ||
      !psaIdentificationRetryTarget(currentEcu(), result, modelPicker.value);
    retryIdentificationButton.disabled = !connected || busy || retryIdentificationButton.hidden;
    identifyButton.disabled = !connected || busy || !canRead();
    const dtcModel = currentDtcModel();
    dtcButton.disabled = !connected || busy || !dtcModel;
    clearButton.disabled = dtcButton.disabled || !dtcsRead || !canRead() || !dtcModel?.clearDtcs;
    clearButton.hidden = !dtcsRead || !canRead() || !dtcModel?.clearDtcs;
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

  function dtcBatchEntries() {
    if (!connected || !selectedVariant) return [];
    const entries = [];
    for (const ecu of selectedVariant.ecus) {
      const result = results.get(ecu.id);
      if (!result && !lastScan?.ids.includes(ecu.id)) continue;
      if (!verifiedEcus.has(ecu.id) || result.state !== 'detected') {
        entries.push({ label: ecu.name, name: ecu.name, route: '', modelName: '',
          skip: verifiedEcus.has(ecu.id) ? scanStateLabels[result.state] :
            hasFaultReadRoute(ecu) ? 'Not verified on this connection' : 'No supported fault-code read' });
        continue;
      }
      for (const module of respondingModules(result)) {
        const { modelKey, identified, candidates, variant, route } = module;
        const link = ecu.models.find(({ key }) => key === modelKey);
        const definition = modelForEcu(ecu, modelKey);
        const unconfirmed = !identified || (definition?.requiresIdentification && !variant);
        const model = psaDtcReadModel(module, result, key => modelForEcu(ecu, key));
        const name = psaModuleName(link?.name, ecu.name);
        const modelName = [link?.name, unconfirmed && 'Model unconfirmed'].filter(Boolean).join(' · ');
        const label = [name, modelName, variant].filter(Boolean).join(' · ');
        const skip = candidates.length > 1 && unconfirmed ? 'Possible models have no common supported fault-code read' :
          'No supported fault-code read on this route';
        entries.push({ id: ecu.id + ':' + (modelKey || route), ecuId: ecu.id, label, name, route, modelName, variant, model, skip });
      }
    }
    return entries;
  }

  function scannedDtcCandidates() {
    return selectedVariant?.ecus.filter(ecu => {
      const result = results.get(ecu.id);
      if (verifiedEcus.has(ecu.id)) return false;
      if (result ? result.state !== 'detected' : !lastScan?.ids.includes(ecu.id)) return false;
      return hasFaultReadRoute(ecu);
    }) || [];
  }

  function updateDtcBatchReadButton() {
    const count = selectedDtcTargets.size;
    readDtcBatchButton.disabled = !connected || busy || count === 0;
    readDtcBatchButton.textContent = 'Read selected fault codes' + (count ? ' (' + count + ')' : '');
  }

  function renderDtcBatchTargets() {
    const entries = dtcBatchEntries();
    const targets = entries.filter(({ model }) => model);
    const available = new Set(targets.map(({ id }) => id));
    for (const id of selectedDtcTargets) {
      if (!available.has(id)) selectedDtcTargets.delete(id);
    }
    const canReadScanned = entries.length > 0;
    for (const button of readScannedDtcButtons) {
      button.hidden = !canReadScanned;
      button.disabled = !connected || busy || !canReadScanned;
    }
    dtcBatchPanel.hidden = scanFaults.hidden && targets.length === 0 && !pendingDtcBatch && !readingScannedDtcs &&
      !element('psa-dtc-batch-status').textContent;
    dtcBatchField.hidden = targets.length === 0;
    dtcBatchField.disabled = busy;
    readDtcBatchButton.hidden = targets.length === 0;
    dtcBatchList.replaceChildren(...targets.map(({ id, label }) => {
      const row = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = id;
      checkbox.checked = selectedDtcTargets.has(id);
      row.append(checkbox, label);
      return row;
    }));
    updateDtcBatchReadButton();
  }

  function refreshScanReuse(readings) {
    lastScan = undefined;
    if (!selectedVariant?.scanAvailable) return;
    try {
      lastScan = latestReusablePsaScan(localStorage, vehiclePicker.value, selectedVariant.id, readings, activeProfile?.id);
    } catch {
      // Scanning still works without browser storage.
    }
    update(connected, busy);
  }

  function mountReadPicker(ids, group) {
    const controls = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, element(id)]));
    const selected = new Set();
    const readings = new Map();
    let parameters = [];
    const pinButton = group === 'parameters' ? element('psa-pin-parameters') : null;

    function updateButtons() {
      controls.field.disabled = busy;
      controls.read.disabled = !connected || busy || !canRead() || selected.size === 0;
      controls.readAll.disabled = !connected || busy || !canRead() || parameters.length === 0;
      if (pinButton) pinButton.disabled = busy || !currentEcu() || !currentModelLink() || !selected.size;
      controls.clear.disabled = busy || selected.size === 0;
      controls.selected.textContent = selected.size + ' selected';
    }

    function renderParameterValues(details, parameter) {
      const read = readings.get(parameter.id);
      const layout = parameterLayout(parameter, verifiedVariant());
      const definitions = (layout?.fields || []).filter(field => !field.unused).map(field => ({
        label: field.name, value: field.unit || field.type?.replaceAll('_', ' ') || 'Field',
      }));
      const values = read?.explanation.fields?.length ? read.rows.slice(0, -1) : read?.rows;
      const rows = values?.length ? values : definitions;
      const fallback = layout ? 'Returns raw hexadecimal data.' : 'The fields depend on the ECU variant.';
      renderValues(details.querySelector('dl'), [
        ...(read?.error ? [{ label: 'Read failed', value: read.error }] : []),
        ...(rows.length ? rows : [{ label: 'Value format', value: fallback }]),
      ]);
    }

    function render() {
      const query = searchText(controls.search.value.trim());
      const visible = parameters.filter(({ id, name, fields }) =>
        [id, '$' + id, name, ...fields.map((field) => field.name)]
          .some((value) => searchText(value ?? '').includes(query)));
      controls.list.replaceChildren();
      for (const parameter of visible) {
        const { id, name, fields } = parameter;
        const row = document.createElement('div');
        row.className = 'psa-parameter-item';
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = id;
        checkbox.checked = selected.has(id);
        const fieldNames = group === 'configuration' && /^Data record /i.test(name)
          ? fields.filter(({ unused }) => !unused).slice(0, 2).map((field) => field.name) : [];
        label.append(checkbox, ['$' + id, ...(fieldNames.length ? fieldNames : [name])].join(' · '));
        const details = document.createElement('details');
        details.dataset.parameter = id;
        const summary = document.createElement('summary');
        summary.textContent = 'Values';
        summary.setAttribute('aria-label', 'Values for $' + id + ' ' + name);
        details.append(summary, document.createElement('dl'));
        details.addEventListener('toggle', () => {
          if (details.open) renderParameterValues(details, parameter);
        });
        row.append(label, details);
        controls.list.append(row);
      }
      controls.count.textContent = visible.length + (group === 'configuration' ? ' configuration records' : ' matching parameters');
      updateButtons();
    }

    controls.search.addEventListener('input', render);
    controls.list.addEventListener('change', ({ target }) => {
      if (!target.matches('input[type="checkbox"]')) return;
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
    controls.readAll.addEventListener('click', () => {
      if (!controls.readAll.disabled) runParameterRead(parameters.map(({ id }) => id), group, true);
    });
    pinButton?.addEventListener('click', () => {
      if (!pinButton.disabled) addDashboardPins([...selected]);
    });
    return {
      update: updateButtons,
      hasParameters: () => parameters.length > 0,
      showReadings(batch) {
        for (const entry of batch) readings.set(entry.parameter.id, entry);
        for (const details of controls.list.querySelectorAll('details[open]')) {
          const parameter = parameters.find(({ id }) => id === details.dataset.parameter);
          renderParameterValues(details, parameter);
        }
      },
      reset(available) {
        parameters = available.filter((entry) => isConfiguration(entry) === (group === 'configuration'));
        selected.clear();
        readings.clear();
        controls.search.value = '';
        controls.details.hidden = parameters.length === 0;
        controls.details.open = group === 'parameters' && parameters.length > 0;
        render();
      },
    };
  }

  function clearResult() {
    readTime = undefined;
    previousConnection = false;
    renderReadTime('psa-read-time');
    renderValues(element('psa-values'));
    element('psa-fault-values').replaceChildren();
    element('psa-fault-values').hidden = true;
    renderPsaExplanations(element('psa-explanations'), [], renderValues);
    element('psa-raw-replies').replaceChildren();
    element('psa-download-exchange').hidden = true;
    pendingReading = undefined;
    element('psa-save-actions').hidden = true;
    saveButton.disabled = false;
    status('psa-save-status', '');
  }

  const pinKey = ({ ecu, modelKey, parameter }) => JSON.stringify([ecu, modelKey, parameter]);

  function dashboardLabel(pin) {
    const ecu = selectedVariant?.ecus.find(({ id }) => id === pin.ecu);
    const name = catalog?.models[pin.modelKey]?.parameters.find(({ id }) => id === pin.parameter)?.name;
    return [ecu?.name || pin.ecu, name, '$' + pin.parameter].filter(Boolean).join(' · ');
  }

  function dashboardGroups() {
    const groups = new Map();
    for (const pin of pins) {
      const ecu = selectedVariant?.ecus.find(({ id }) => id === pin.ecu);
      const link = ecu?.models.find(({ key }) => key === pin.modelKey);
      const result = results.get(pin.ecu);
      if (!link || result?.state !== 'detected' || !verifiedEcus.has(pin.ecu)) continue;
      const profile = result.connectionProfiles?.[pin.modelKey];
      const module = respondingModules(result).find(({ modelKey }) => modelKey === pin.modelKey);
      if (!profile || !module) continue;
      const model = { ...psaModelForRoute(catalog.models[pin.modelKey], link), connectionProfile: profile };
      if (model.identificationOnly || (model.requiresIdentification && !module.variant)) continue;
      const parameter = availablePsaParameters(model, module.variant).find(({ id }) => id === pin.parameter);
      if (!parameter || isConfiguration(parameter)) continue;
      const key = JSON.stringify([pin.ecu, pin.modelKey]);
      if (!groups.has(key)) groups.set(key, { model, variant: module.variant, pins: [] });
      groups.get(key).pins.push(pin);
    }
    return [...groups.values()];
  }

  function updateDashboardControls() {
    const ready = connected && !busy && dashboardGroups().length > 0;
    dashboardRead.disabled = !ready || liveDashboard;
    dashboardLive.disabled = !liveDashboard && !ready;
    dashboardLive.textContent = liveDashboard ? 'Stop live updates' : 'Start live updates';
    for (const button of dashboardPins.querySelectorAll('button')) button.disabled = busy || liveDashboard;
  }

  function renderDashboardPins() {
    dashboard.hidden = !selectedVariant?.scanAvailable;
    dashboardPins.replaceChildren();
    for (const pin of pins) {
      const row = document.createElement('div');
      row.className = 'dashboard-pin';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + dashboardLabel(pin));
      remove.dataset.pin = pinKey(pin);
      row.append(dashboardLabel(pin), remove);
      dashboardPins.append(row);
    }
    if (!pins.length) dashboardPins.textContent = 'Select parameters in an ECU’s Parameters panel to add them here.';
    updateDashboardControls();
  }

  function changeDashboardPins(next) {
    try {
      saveDashboardPreset(localStorage, vehiclePicker.value, selectedVariant.id, activeProfile?.id, next);
    } catch (error) {
      status('psa-dashboard-status', 'Could not save dashboard parameters. ' + error.message, 'error');
      return;
    }
    stopDashboard();
    pins = next;
    clearDashboardReading();
    renderDashboardPins();
    return true;
  }

  function addDashboardPins(parameters) {
    const next = new Map(pins.map(pin => [pinKey(pin), pin]));
    for (const parameter of parameters) {
      const pin = { ecu: ecuPicker.value, modelKey: modelPicker.value, parameter };
      next.set(pinKey(pin), pin);
    }
    if (changeDashboardPins([...next.values()])) {
      showWorkspace(dashboardTab, true);
      dashboardTab.focus({ preventScroll: true });
    }
  }

  function clearDashboardReading() {
    pendingDashboard = undefined;
    const results = element('psa-dashboard-values');
    results.replaceChildren();
    results.hidden = true;
    dashboardSave.hidden = true;
    status('psa-dashboard-status', '');
    status('psa-dashboard-save-status', '');
  }

  async function readDashboard() {
    if (!connected || busy) return;
    const groups = dashboardGroups();
    if (!groups.length) return;
    const { code: vehicle } = currentVehicle();
    const { id: variantId, label: variant } = selectedVariant;
    await runOperation('psa-dashboard-status', 'Reading dashboard parameters…', async (session) => {
      const traced = traceSession(session, { timestamped: true });
      const values = new Map();
      const available = new Set(groups.flatMap(group => group.pins.map(pinKey)));
      for (const group of groups) {
        if (traced.closed) break;
        try {
          const batch = await readPsaParameters(traced, group.model, group.pins.map(pin => pin.parameter), undefined, group.variant);
          const time = dashboardDate.format(Date.now());
          for (const entry of batch) {
            const pin = group.pins.find(({ parameter }) => parameter === entry.parameter.id);
            const fields = entry.rows?.length > 1 ? entry.rows.slice(0, -1) : entry.rows;
            const value = entry.error ? 'Read failed · ' + entry.error :
              fields.map(field => field.label + ' ' + field.value).join(' · ') + ' · ' + time;
            values.set(pinKey(pin), { fields, value, read: !entry.error });
          }
        } catch (error) {
          for (const pin of group.pins) values.set(pinKey(pin), { value: 'Read failed · ' + error.message });
          break;
        }
      }
      const rows = pins.map(pin => ({ label: dashboardLabel(pin),
        value: values.get(pinKey(pin))?.value || (available.has(pinKey(pin)) ? 'Not read' : 'Awaiting ECU verification') }));
      const successes = [...values.values()].filter(entry => entry.read).length;
      const results = element('psa-dashboard-values');
      results.replaceChildren(...pins.map((pin, index) => {
        const row = rows[index];
        const fields = values.get(pinKey(pin))?.fields;
        const group = document.createElement('div');
        const list = document.createElement('dl');
        if (fields?.length) {
          const label = document.createElement('p');
          label.textContent = row.label;
          group.append(label);
        }
        renderValues(list, fields?.length ? fields : [row]);
        group.append(list);
        return group;
      }));
      results.hidden = false;
      pendingDashboard = successes ? makePsaLiveReading({ vehicle, variant, variantId, ...vehicleProfileMetadata(activeProfile),
        time: Date.now(), rows, exchanges: traced.exchanges }) : undefined;
      dashboardSave.hidden = !pendingDashboard;
      dashboardSave.disabled = !pendingDashboard;
      status('psa-dashboard-save-status', '');
      status('psa-dashboard-status', successes + ' of ' + pins.length + ' parameters read.', successes ? 'ready' : 'idle');
      return pendingDashboard;
    });
  }

  function stopDashboard() {
    liveDashboard = false;
    clearTimeout(dashboardTimer);
  }

  async function sampleDashboard() {
    if (!liveDashboard) return;
    if (!connected || section.hidden || element('psa-live').hidden || activeTab !== dashboardTab || document.hidden) {
      stopDashboard();
      updateDashboardControls();
      return;
    }
    await readDashboard();
    if (liveDashboard) dashboardTimer = setTimeout(sampleDashboard, 3000);
  }

  dashboardPins.addEventListener('click', ({ target }) => {
    const remove = target.closest('button[data-pin]');
    if (remove && !remove.disabled) changeDashboardPins(pins.filter(pin => pinKey(pin) !== remove.dataset.pin));
  });
  dashboardRead.addEventListener('click', readDashboard);
  dashboardLive.addEventListener('click', () => {
    if (liveDashboard) {
      stopDashboard();
      updateDashboardControls();
    } else if (!dashboardLive.disabled) {
      liveDashboard = true;
      updateDashboardControls();
      sampleDashboard();
    }
  });
  dashboardSave.addEventListener('click', () => {
    if (pendingDashboard && persistReading(pendingDashboard, 'psa-dashboard-save-status')) dashboardSave.disabled = true;
  });

  function hideConfirmation() {
    element('psa-clear-confirmation').hidden = true;
  }

  function markLastReading() {
    if (readTime !== undefined) renderReadTime('psa-read-time', readTime, 'Last reading');
  }

  function showModel() {
    const model = currentModel();
    const ecu = currentEcu();
    if (ecu) ecuTitle.textContent = psaModuleName(currentModelLink()?.name, ecu.name);
    const variant = verifiedVariant();
    const available = availablePsaParameters(model, variant);
    const readable = canRead();
    parameterPicker.reset(readable ? available : []);
    configPicker.reset(readable ? available : []);
    identifyButton.hidden = !readable || !ecuIdentificationIds(model, variant).length;
    dtcButton.hidden = !currentDtcModel();
    dtcButton.textContent = 'Read fault codes';
    dtcsRead = false;
    hideConfirmation();
    element('psa-read').hidden = !currentDtcModel() && (!readable || !available.length);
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
      ...vehicleProfileMetadata(activeProfile),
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
    const ecu = currentEcu();
    const model = currentModel();
    const route = [model.requestId + ' → ' + model.responseId, model.extendedAddress && 'L' + model.extendedAddress]
      .filter(Boolean).join(' · ');
    const key = faultCountKey(ecu.id, route);
    const rows = faultRows(faults);
    const { summary: count } = faultCodeGroups(rows);
    liveFaultCounts.set(key, count);
    renderScanResults();
    showSnapshot(rows.length ? rows : [{ label: 'Trouble codes', value: 'No matching DTCs returned' }], exchanges);
    if (!rows.length) return;
    element('psa-values').hidden = true;
    const container = element('psa-fault-values');
    const summary = document.createElement('p');
    appendFaultSummary(summary, count);
    container.append(summary);
    appendFaultRows(container, rows);
    container.hidden = false;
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
      reading.vehicleProfileId === activeProfile?.id &&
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
      if (link && attempt.modelKeys?.length && !attempt.modelKeys.includes(link.key)) continue;
      rows.push({
        label: psaConnectionLabel(attempt) + ' · $' + attempt.request,
        value: [scanStateLabels[attempt.state] || attempt.state,
          attempt.rejected === undefined ? '' : 'NRC $' + attempt.rejected.toString(16).toUpperCase().padStart(2, '0'),
          attempt.error].filter(Boolean).join(' · '),
      });
      if (attempt.variantCheck) {
        rows.push({ label: 'Variant check $' + attempt.variantCheck.request, value: variantCheckStatus(attempt.variantCheck) });
      }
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
    for (const { request, data, modelKeys } of result?.replies || []) {
      if (link && modelKeys?.length && !modelKeys.includes(link.key)) continue;
      const sessionPrefix = request === '10C0' ? '50 C0' : request === '81' ? 'C1' : request === '1003' ? '50 03' : '';
      rows.push({ label: (sessionPrefix ? 'Session reply $' : 'Identification $') + request,
        value: [sessionPrefix, formatHex(data)].filter(Boolean).join(' ') });
    }
    if (result?.state === 'rejected') {
      rows.push({ label: 'Negative response code', value: '$' + result.rejected.toString(16).toUpperCase().padStart(2, '0') });
    }
    if (link?.nodeRequestId) rows.push({ label: 'Node table CAN IDs', value: '$' + link.nodeRequestId + ' → $' + link.nodeResponseId });
    if (model?.identificationOnly) rows.push({ label: 'Availability',
      value: model.readDtcs ? 'Identification and fault-code reads' : 'Scan identification only' });
    else if (link?.nodeRequestId) rows.push({ label: 'Availability', value: 'Offline definition · CAN addresses conflict' });
    renderValues(element('psa-identification'), rows);
    renderValues(element('psa-references'), referenceRows.get(modelPicker.value));
  }

  function showEcu(preferredModel) {
    const ecu = currentEcu();
    element('psa-no-ecu').hidden = Boolean(ecu);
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
      const label = definition.identificationOnly ? (definition.readDtcs ? 'Identification and faults' : 'Scan identification only') :
        model.nodeRequestId ? 'Offline definition' : definition.protocol;
      modelPicker.add(new Option(model.name + ' · ' + label, model.key));
    }
    const matchedModel = identifiedPsaModelKey(result?.identity);
    if (eligible.some(({ key }) => key === preferredModel)) modelPicker.value = preferredModel;
    else if (eligible.some(({ key }) => key === matchedModel)) modelPicker.value = matchedModel;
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
    stopDashboard();
    verifiedEcus.clear();
    liveFaultCounts.clear();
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
    const labels = { detected: 'Detected', rejected: 'Rejected', 'no-reply': 'No reply', invalid: 'Invalid reply' };
    const counts = { detected: 0, rejected: 0, 'no-reply': 0, invalid: 0 };
    for (const [id, result] of results) {
      const modules = result.state === 'detected' ? respondingModules(result) : [{}];
      counts[result.state] += modules.length;
      if (result.state !== resultFilter) continue;
      const ecu = selectedVariant.ecus.find(ecu => ecu.id === id);
      for (const { route, modelKey, identified, variant, variantCheck } of modules) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.ecu = id;
        if (modelKey) button.dataset.model = modelKey;
        button.disabled = busy;
        const model = ecu.models.find(({ key }) => key === modelKey)?.name;
        const title = document.createElement('span');
        title.textContent = psaModuleName(model, ecu.name);
        const details = document.createElement('span');
        details.className = 'psa-result-details';
        const identification = identified ? [model, variant || 'Variant unresolved'] :
          route ? [model, model ? 'Model unconfirmed' : 'Model unresolved'] : [];
        const check = variantCheck && !['matched', 'unresolved'].includes(variantCheck.state)
          ? '$' + variantCheck.request + ' · ' + variantCheckStatus(variantCheck) : '';
        details.textContent = [...identification, modules.length > 1 ? route : '', check,
          result.state === 'detected' ? currentStatus(ecu) : ''].filter(Boolean).join(' · ');
        const faultCount = liveFaultCounts.get(faultCountKey(id, route));
        if (faultCount) {
          if (details.textContent) details.append(' · ');
          appendFaultSummary(details, faultCount);
        }
        button.append(title);
        if (details.textContent) button.append(details);
        item.append(button);
        responderList.append(item);
      }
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
    const detected = respondingModules(result);
    for (const module of detected) {
      const read = scanFaultRead(result, module, detected.length);
      if (read?.details) liveFaultCounts.set(faultCountKey(ecu.id, module.route), faultCodeGroups(read.details).summary);
    }
    catalogRows.get(ecu.id).textContent = currentStatus(ecu);
    if (result.state === 'detected' || result.state === 'rejected') reportVehicleReply();
    renderScanResults();
  }

  function selectVariant() {
    if (activeProfile && (activeProfile.vehicle !== vehiclePicker.value || activeProfile.variantId !== variantPicker.value)) {
      activeProfile = undefined;
      vehicleProfileName.value = '';
    }
    vehicleProfilePicker.value = activeProfile?.id || '';
    try {
      localStorage.setItem(vehicleSelectionKey, JSON.stringify({ vehicle: vehiclePicker.value, variant: variantPicker.value,
        profileId: activeProfile?.id }));
    } catch {
      // Browsing the catalog also works when browser storage is unavailable.
    }
    const vehicle = catalog.vehicles.find(({ code }) => code === vehiclePicker.value);
    selectedVariant = vehicle?.variants.find(({ id }) => id === variantPicker.value);
    scanTab.disabled = !selectedVariant;
    ecuTab.disabled = !selectedVariant?.ecus.length;
    dashboardTab.disabled = !selectedVariant?.scanAvailable;
    if (activeTab.disabled) showWorkspace(vehicleTab);
    stopDashboard();
    clearDashboardReading();
    pins = [];
    try {
      if (selectedVariant) pins = dashboardPreset(localStorage, vehicle.code, selectedVariant.id, activeProfile?.id);
    } catch {
      // The vehicle remains selectable when browser storage is unavailable.
    }
    renderDashboardPins();
    selectedDtcTargets.clear();
    liveFaultCounts.clear();
    clearDtcBatch();
    scanFaults.hidden = true;
    refreshScanReuse();
    pendingScan = undefined;
    element('psa-scan-save-actions').hidden = true;
    progress.hidden = true;
    status('psa-scan-save-status', '');
    if (!selectedVariant) {
      results.clear();
      element('psa-vehicle-data').hidden = true;
      element('psa-profile').textContent = '';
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
    const scanUnavailable = element('psa-scan-unavailable');
    scanUnavailable.hidden = selectedVariant.scanAvailable;
    scanUnavailable.textContent = selectedVariant.scanUnavailableReason === 'no-routes' ?
      'The catalog has no matching diagnostic socket routes for this variant.' :
      'This variant has no documented network supported by the live scanner. The scanner uses 11-bit CAN at 500 kbit/s.';
    const architecture = selectedVariant.architecture === 'none' ?
      'Architecture unavailable' : selectedVariant.architecture;
    const scannable = selectedVariant.ecus.filter(({ models }) => models.length).length;
    element('psa-profile').textContent = [activeProfile?.name || vehicle.name.split(' / ')[0], selectedVariant.label].join(' · ');
    element('psa-variant-context').textContent = [architecture, selectedVariant.years,
      selectedVariant.scanAvailable ? 'Scan available · ' + scannable + ' of ' + selectedVariant.ecus.length + ' ECU groups covered' :
        'Catalog only'].filter(Boolean).join(' · ');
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

  function renderVehicleProfiles() {
    vehicleProfilePicker.replaceChildren(new Option('No saved vehicle selected', ''),
      ...profiles.map(profile => new Option(profile.name + ' · ' + profile.vehicle, profile.id)));
    vehicleProfilePicker.value = activeProfile?.id || '';
    vehicleProfileName.value = activeProfile?.name || '';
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
    if (section.hidden || element('psa-live').hidden || catalog || loading) return;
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
        saved = readVehicleSelection(localStorage);
        profiles = listVehicleProfiles(localStorage);
      } catch {
        // An unavailable store or invalid entry leaves the vehicle picker at its default.
      }
      activeProfile = profiles.find(profile => profile.id === saved?.profileId);
      renderVehicleProfiles();
      showVehicles(saved?.vehicle);
      selectVehicle(saved?.variant);
      element('psa-controls').hidden = false;
      if (selectedVariant) showWorkspace(scanTab);
      status('psa-source-status', '');
    } catch {
      vehiclePicker.replaceChildren();
      catalog = undefined;
      status('psa-source-status', 'The PSA-RE catalog could not load. Select PSA again to retry.', 'error');
    } finally {
      loading = false;
    }
  }

  vehicleProfilePicker.addEventListener('change', () => {
    activeProfile = profiles.find(({ id }) => id === vehicleProfilePicker.value);
    if (activeProfile) {
      showVehicles(activeProfile.vehicle);
      selectVehicle(activeProfile.variantId);
    } else selectVariant();
    vehicleProfileName.value = activeProfile?.name || '';
    status('psa-vehicle-profile-status', '');
  });
  vehicleProfileName.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || renameProfileButton.disabled) return;
    event.preventDefault();
    vehicleProfileName.form.requestSubmit(renameProfileButton);
  });
  element('psa-vehicle-profile-form').addEventListener('submit', event => {
    event.preventDefault();
    const renaming = event.submitter === renameProfileButton;
    if (renaming ? renameProfileButton.disabled : saveVehicleProfile.disabled) return;
    try {
      activeProfile = renaming ? renameVehicleProfile(localStorage, activeProfile, vehicleProfileName.value) :
        addVehicleProfile(localStorage, vehicleProfileName.value, vehiclePicker.value, selectedVariant.id);
      profiles = listVehicleProfiles(localStorage);
      renderVehicleProfiles();
      if (renaming) element('psa-profile').textContent = [activeProfile.name, selectedVariant.label].join(' · ');
      else selectVariant();
      onHistoryChanged();
      status('psa-vehicle-profile-status', (renaming ? 'Renamed to ' : 'Saved ') + activeProfile.name + '.', 'ready');
    } catch (error) {
      status('psa-vehicle-profile-status', error.message, 'error');
    }
  });
  deleteProfileButton.addEventListener('click', () => {
    if (deleteProfileButton.disabled) return;
    const profile = activeProfile;
    if (!window.confirm('Delete “' + profile.name + '” and its dashboard preset and reusable scan? Saved readings will remain in History.')) return;
    try {
      deleteReusablePsaScan(localStorage, profile);
      deleteVehicleProfile(localStorage, profile);
      activeProfile = undefined;
      profiles = listVehicleProfiles(localStorage);
      renderVehicleProfiles();
      selectVariant();
      onHistoryChanged();
      status('psa-vehicle-profile-status', 'Deleted ' + profile.name + '.', 'ready');
      vehicleProfilePicker.focus();
    } catch (error) {
      status('psa-vehicle-profile-status', error.message, 'error');
    }
  });
  vehicleSearch.addEventListener('input', () => showVehicles());
  vehiclePicker.addEventListener('change', () => selectVehicle());
  variantPicker.addEventListener('change', selectVariant);
  ecuPicker.addEventListener('change', () => openEcu());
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
    scanFaults.hidden = true;
    reset();
    runEcuScan(selectedVariant);
  });

  retryUnverifiedButton.addEventListener('click', () => {
    if (retryUnverifiedButton.disabled) return;
    const ecus = unverifiedResponders();
    if (ecus.length) runEcuScan({ ...selectedVariant, ecus }, { retrying: true });
  });

  function runEcuScan(variant, { retrying = false } = {}) {
    const project = currentProject();
    const total = variant.ecus.filter(({ models }) => models.length).length;
    const report = {
      ...vehicleProfileMetadata(activeProfile),
      vehicle: vehiclePicker.value, variant: variant.label, variantId: variant.id,
      adapter: element('adapter-id').textContent, firmware: element('firmware').textContent,
      includeFaults: !retrying && includeFaults.checked, scanMode: 'variable', total, ecus: [], time: Date.now(),
    };
    if (retrying) report.scope = 'unverified';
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
    const operation = retrying ? 'Retrying unverified ECUs' : 'Scanning ECUs';
    runOperation('psa-status', operation + '…', async (session) => {
      status('psa-status', operation + ' · ' + scanSummary(report));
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
          if (retrying && id === ecuPicker.value) {
            modelPicker.value = '';
            showEcu();
          }
          progress.value = report.ecus.length;
          status('psa-status', (stopRequested ? 'Stopping · ' : '') + scanSummary(report));
        }, { shouldStop: () => stopRequested, includeFaults: report.includeFaults, project,
          scanMode: report.scanMode });
        outcome = report.ecus.length === total ? 'complete' : 'stopped';
        if (connected) {
          if (!retrying) showEcu();
          const completed = retrying ? 'Retry complete' : 'Scan complete';
          status('psa-status', (outcome === 'stopped' ? 'Stopped' : completed) + ' · ' + scanSummary(report), 'ready');
        }
      } catch (error) {
        report.error = error.message;
        if (connected && !retrying) showEcu();
        status('psa-status', (retrying ? 'Retry interrupted' : 'Scan interrupted') + ' · ' + scanSummary(report) + '. ' + report.error, 'error');
      } finally {
        scanning = false;
        stopScan.hidden = true;
        progress.hidden = true;
        if (report.includeFaults) showScanFaults(report);
        if (traced.exchanges.length) {
          pendingScan = makePsaScan({ ...report, outcome, exchanges: traced.exchanges });
          if (!retrying && pendingScan && outcome === 'complete') {
            try {
              saveReusablePsaScan(localStorage, pendingScan);
              onHistoryChanged();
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
  }

  reuseButton.addEventListener('click', () => {
    if (reuseButton.disabled) return;
    scanFaults.hidden = true;
    reset();
    for (const ecu of selectedVariant.ecus) {
      if (!ecu.models.length || !lastScan.ids.includes(ecu.id)) continue;
      results.set(ecu.id, { state: 'detected', modelKeys: [], lastSeen: lastScan.time });
      catalogRows.get(ecu.id).textContent = currentStatus(ecu);
    }
    progress.hidden = true;
    renderScanResults();
    status('psa-status', results.size ? 'Last seen ' + scanDate.format(lastScan.time) +
      ' · Open an ECU or retry the unverified ECUs.' : 'The last scan has no responders in the current catalog.');
    update(connected, busy);
  });

  function openEcu(preferredModel) {
    showEcu(preferredModel);
    if (results.get(ecuPicker.value)?.state === 'detected' && !verifiedEcus.has(ecuPicker.value)) retryEcu(preferredModel);
  }

  responderList.addEventListener('click', ({ target }) => {
    const button = target.closest('button[data-ecu]');
    const id = button?.dataset.ecu;
    if (!id || busy) return;
    ecuPicker.value = id;
    showWorkspace(ecuTab, true);
    openEcu(button.dataset.model);
    if (results.get(id)?.state === 'rejected') element('psa-ecu-details').open = true;
    ecuTitle.focus({ preventScroll: true });
  });

  function retryEcu(preferredModel) {
    if (retryButton.disabled) return;
    const ecu = currentEcu();
    const verifyingPreviousResult = results.get(ecu.id)?.state === 'detected' && !verifiedEcus.has(ecu.id);
    runOperation('psa-retry-status', 'Checking ' + ecu.name + '…', async (session) => {
      await scanPsaEcus(session, { ecus: [ecu] }, catalog.models, (_, result) => {
        if (!connected) return;
        resultFilter = result.state;
        storeScanResult(ecu, result);
        if (verifyingPreviousResult) modelPicker.value = '';
        showEcu(result.modelKeys.includes(preferredModel) ? preferredModel : undefined);
        status('psa-retry-status', result.state === 'detected' ? '' : scanStateLabels[result.state]);
      }, { project: currentProject() });
    });
  }
  retryButton.addEventListener('click', () => retryEcu());

  retryIdentificationButton.addEventListener('click', () => {
    if (retryIdentificationButton.disabled) return;
    const ecu = currentEcu();
    const key = modelPicker.value;
    const previous = results.get(ecu.id);
    runOperation('psa-retry-status', 'Retrying ECU variant identification…', async (session) => {
      const { retry, result } = await retryPsaIdentification(session, ecu, catalog.models, key, previous, currentProject());
      if (!connected) return;
      if (!result) {
        status('psa-retry-status', retry?.state === 'detected' ? 'Variant unresolved · model identification did not match.' :
          (scanStateLabels[retry?.state] || 'No matching reply') + ' · variant still unresolved.');
        return;
      }
      storeScanResult(ecu, result);
      const variant = verifiedVariant();
      if (variant) showModel();
      else renderModelOverview();
      const check = retry.scenarios.find(attempt => attempt.variantCheck)?.variantCheck;
      status('psa-retry-status', variant ? 'Variant identified · ' + variant : check ?
        'Variant unresolved · $' + check.request + ' · ' + variantCheckStatus(check) : 'Variant unresolved.', variant ? 'ready' : 'idle');
    });
  });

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
  element('psa-download-scan-report').addEventListener('click', () => downloadFile(psaReportFile(pendingScan)));

  function runParameterRead(ids, group, all = false) {
    const model = currentModel();
    const identifying = group === 'identification';
    const records = group === 'configuration' ? 'configuration records' : 'parameters';
    hideConfirmation();
    runOperation('psa-read-status', identifying ? 'Reading ECU identification…' :
      'Reading ' + (all ? 'all ' + ids.length : ids.length + ' selected') + ' ' + records + '…', async (session) => {
      markLastReading();
      const traced = traceSession(session, { timestamped: true });
      const batch = await readPsaParameters(traced, model, ids, (done, total) => {
        if (connected) status('psa-read-status', 'Checked ' + done + ' of ' + total + ' requests…');
      }, verifiedVariant());
      if (!connected) return;
      if (!identifying) (group === 'configuration' ? configPicker : parameterPicker).showReadings(batch);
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
    const model = currentDtcModel();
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

  function clearDtcBatch() {
    pendingDtcBatch = undefined;
    const batch = element('psa-dtc-batch-values');
    batch.replaceChildren();
    batch.hidden = true;
    element('psa-dtc-batch-save-actions').hidden = true;
    status('psa-dtc-batch-status', '');
    status('psa-dtc-batch-save-status', '');
  }

  function showScanFaults(report) {
    const detected = report.ecus.filter(({ state }) => state === 'detected');
    const container = element('psa-scan-fault-values');
    container.replaceChildren();
    let codes = 0;
    let read = 0;
    let total = 0;
    for (const ecu of detected) {
      const modules = respondingModules(ecu);
      const links = selectedVariant.ecus.find(item => item.id === ecu.id)?.models || [];
      for (const module of modules) {
        total++;
        const link = links.find(({ key }) => key === module.modelKey);
        const label = psaModuleName(link?.name, ecu.name) + (modules.length > 1 ? ' · ' + module.route : '');
        const result = scanFaultRead(ecu, module, modules.length);
        const details = result?.details || [];
        if (result?.details) {
          read++;
          codes += details.length;
        }
        const summary = result?.error ? 'Read failed · ' + result.error :
          !result ? 'Skipped · No fault-code read recorded during the scan' :
          !details.length ? 'No matching DTCs returned' : faultCodeGroups(details).summary;
        const group = container.appendChild(document.createElement('div'));
        renderValues(group.appendChild(document.createElement('dl')), [{ label, value: summary }]);
        appendFaultRows(group, details);
      }
    }
    status('psa-scan-fault-status', read + ' of ' + total + ' detected modules read successfully' +
      (read ? ' · ' + codes + (codes === 1 ? ' fault code' : ' fault codes') : ' · No fault-code reads succeeded'));
    container.hidden = !detected.length;
    scanFaults.hidden = false;
    dtcBatchPanel.hidden = false;
    dtcBatchPanel.open = true;
  }

  function appendFaultRows(container, rows) {
    const { visible, other } = faultCodeGroups(rows);
    if (visible.length) renderValues(container.appendChild(document.createElement('dl')), visible);
    if (other.length) dataDetails(container, 'Other confirmed faults (' + other.length + ')', other, renderValues);
  }

  function showDtcBatch(modules, exchanges, interruption) {
    const batch = element('psa-dtc-batch-values');
    for (const module of modules) {
      const { label, summary, details } = module;
      const group = document.createElement('div');
      const list = document.createElement('dl');
      renderValues(list, [{ label, value: summary }]);
      group.append(list);
      appendFaultRows(group, details);
      const text = faultExchangeText(exchanges, module);
      if (text) {
        const raw = document.createElement('details');
        const title = document.createElement('summary');
        const reply = document.createElement('pre');
        title.textContent = 'Raw exchanges';
        reply.className = 'raw-exchange recorded-exchange';
        reply.textContent = text;
        raw.append(title, reply);
        group.append(raw);
      }
      batch.append(group);
    }
    if (interruption) {
      const list = document.createElement('dl');
      renderValues(list, [{ label: 'Batch interrupted', value: interruption }]);
      batch.append(list);
    }
    batch.hidden = false;
  }

  dtcBatchList.addEventListener('change', ({ target }) => {
    if (!target.matches('input[type="checkbox"]')) return;
    if (target.checked) selectedDtcTargets.add(target.value);
    else selectedDtcTargets.delete(target.value);
    updateDtcBatchReadButton();
  });

  readDtcBatchButton.addEventListener('click', () => {
    if (readDtcBatchButton.disabled) return;
    runDtcBatch();
  });

  for (const button of readScannedDtcButtons) {
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      const candidates = scannedDtcCandidates();
      readingScannedDtcs = true;
      showWorkspace(scanTab);
      dtcBatchPanel.hidden = false;
      dtcBatchPanel.open = true;
      dtcBatchPanel.querySelector('summary').focus();
      try {
        await runDtcBatch(candidates);
      } finally {
        readingScannedDtcs = false;
        renderDtcBatchTargets();
      }
    });
  }

  function runDtcBatch(candidates) {
    const { code: vehicle } = currentVehicle();
    const { label: variant, id: variantId } = selectedVariant;
    clearDtcBatch();
    return runOperation('psa-dtc-batch-status',
      candidates ? 'Reading scanned ECU fault codes…' : 'Reading selected ECU fault codes…', async (session) => {
      const traced = traceSession(session, { timestamped: true });
      let verificationError;
      if (candidates?.length) {
        let checked = 0;
        status('psa-dtc-batch-status', 'Verifying ' + candidates.length + ' previously detected ECU groups…');
        try {
          await scanPsaEcus(traced, { ecus: candidates }, catalog.models, (id, result) => {
            if (!connected) return;
            storeScanResult(candidates.find(ecu => ecu.id === id), result);
            status('psa-dtc-batch-status', 'Checked ' + ++checked + ' of ' + candidates.length + ' ECU groups…');
          }, { project: currentProject() });
        } catch (error) {
          verificationError = error.message;
        }
        if (connected) showEcu();
      }
      if (!connected) return;
      const entries = dtcBatchEntries().filter(({ id }) => candidates || selectedDtcTargets.has(id));
      const targets = entries.filter(({ model }) => model);
      const boundaries = [traced.exchanges.length];
      const { results, interruption } = targets.length && !verificationError ?
        await readPsaDtcBatch(traced, targets.map(({ model }) => model), (done, total) => {
          boundaries.push(traced.exchanges.length);
          status('psa-dtc-batch-status', 'Checked ' + done + ' of ' + total + ' modules…');
        }) : { results: [], interruption: verificationError };
      const targetIndices = new Map(targets.map(({ id }, index) => [id, index]));
      const modules = entries.map(({ id, ecuId, label, name, route, modelName, variant, model, skip }) => {
        const index = targetIndices.get(id);
        const result = results[index];
        const details = faultRows(result?.faults || []);
        const summary = !model ? 'Skipped · ' + skip : !result ? 'Not attempted' : !result.faults ? 'Read failed · ' + result.error :
          !details.length ? 'No matching DTCs returned' : faultCodeGroups(details).summary;
        if (connected && result?.faults) {
          liveFaultCounts.set(faultCountKey(ecuId, route), faultCodeGroups(details).summary);
        }
        return { label, name, route, model: modelName, variant, summary, details,
          exchangeStart: result && boundaries[index], exchangeEnd: result && boundaries[index + 1] };
      });
      if (connected) renderScanResults();
      const rows = modules.flatMap(({ label, summary, details }) =>
        [{ label, value: summary }, ...details.map(code => ({ label: label + ' · ' + code.label, value: code.value }))]);
      if (interruption) rows.push({ label: 'Batch interrupted', value: interruption });
      showDtcBatch(modules, traced.exchanges, interruption);
      pendingDtcBatch = makePsaDtcBatch({ vehicle, variant, variantId, ...vehicleProfileMetadata(activeProfile),
        time: Date.now(), rows, modules, interruption,
        exchanges: traced.exchanges.length ? traced.exchanges : undefined });
      element('psa-dtc-batch-save-actions').hidden = !pendingDtcBatch;
      saveDtcBatchButton.disabled = !pendingDtcBatch;
      const successes = results.filter(({ faults }) => faults).length;
      const summary = targets.length ? successes + ' of ' + targets.length + ' modules read successfully.' :
        'No verified modules support fault-code reads.';
      const skipped = entries.length - targets.length;
      status('psa-dtc-batch-status', summary + (skipped ? ' ' + skipped + ' skipped.' : ''),
        interruption ? 'error' : targets.length && successes === targets.length ? 'ready' : 'idle');
      return pendingDtcBatch;
    });
  }

  saveDtcBatchButton.addEventListener('click', () => {
    if (pendingDtcBatch && persistReading(pendingDtcBatch, 'psa-dtc-batch-save-status')) saveDtcBatchButton.disabled = true;
  });
  element('psa-dtc-batch-report').addEventListener('click', () => downloadFile(psaReportFile(pendingDtcBatch)));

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
    liveFaultCounts.delete(faultCountKey(currentEcu().id, model.requestId + ' → ' + model.responseId));
    renderScanResults();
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
    const context = { vehicle: vehiclePicker.value, variant: variantPicker.value, ...vehicleProfileMetadata(activeProfile) };
    if (!includeEcu) {
      context.scanMode = 'variable';
      context.scanRouteVersion = psaScanRouteVersion;
    }
    if (includeEcu && ecuPicker.value) context.ecu = ecuPicker.value;
    if (includeEcu && modelPicker.value) context.model = modelPicker.value;
    return context;
  }

  return { update, disconnectSession, traceContext, showEcuHistory, refreshScanReuse, loadCatalog,
    profileMetadata: () => catalog ? vehicleProfileMetadata(activeProfile) : undefined };
}
