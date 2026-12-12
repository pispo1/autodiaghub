import { chooseAdapter, openAdapter } from './ble.mjs';
import { openSerialAdapter } from './serial.mjs';
import { monitorCanBus, monitorCaptureFile, monitorIds } from './can-monitor.mjs';
import { obdProtocols, readAdapterHealth, readGeneralAdapterDetails, readVehicleHealth, testAdapterCapabilities,
  testVehicleProtocol, verifyAdapterMultiframe } from './obd.mjs';
import { identifierName, modes, readGeneralOBD } from './modes.mjs';
import { clearSavedReadings, compareScans, deleteReading, faultCharacteristic, hasReusablePsaScans, historyBackupFile, importHistoryBackup, listReadings, makeReading, rawExchangeFile, saveReading,
  scanBaselines, scanRows, scanSummary, traceSession, trendFor } from './history.mjs';
import { runCanCommandBatch } from './psa.mjs';
import { identifiedPsaModelKey } from './psa-decode.mjs';
import { appendFaultSummary, mountPsaView, renderPsaExplanations } from './psa-view.mjs';
import { psaReportFile, supportsPsaReport } from './psa-report.mjs';
import { activeVehicleProfileMetadata, listVehicleProfiles } from './vehicle-profiles.mjs';
import { createSessionTrace, readSessionTrace, saveSessionTrace, sessionTraceFile, sessionTraceKey } from './session-trace.mjs';
import { needsReplayCatalog, recoverReplayReading, replayDestination, replayDetectedRows, replayEntries, replayOperationName,
  replayPreview, replayRawText } from './session-replay.mjs';

const element = (id) => document.getElementById(id);
const connect = element('connect');
const connectSerial = element('connect-serial');
const disconnect = element('disconnect');
const health = element('health');
const capabilityCheck = element('adapter-capability-check');
const multiframeCheck = element('adapter-multiframe-check');
const generalAdapterRead = element('adapter-general-read');
const adapterTestProtocol = element('adapter-test-protocol');
const adapterTestProtocolRun = element('adapter-test-protocol-run');
const scan = element('scan');
const discover = element('discover');
const readAll = element('read-all');
const service = element('service');
const serialBaud = element('serial-baud');
const codes = element('codes');
const values = element('obd-values');
const modePicker = element('obd-mode');
const identifier = element('obd-identifier');
const frame = element('obd-frame');
const sensor = element('obd-sensor');
const supportedPicker = element('obd-supported');
const saveButton = element('save-reading');
const refreshButton = element('refresh-app');
const sessionDownload = element('session-download');
const commandInput = element('adapter-command-input');
const commandRun = element('adapter-command-run');
const commandAllowStateChanges = element('adapter-command-allow-state-changes');
const commandOutput = element('adapter-command-output');
const monitorMode = element('can-monitor-mode');
const monitorInput = element('can-monitor-ids');
const monitorPresets = element('can-monitor-presets');
const monitorSave = element('can-monitor-save');
const monitorDelete = element('can-monitor-delete');
const monitorStart = element('can-monitor-start');
const monitorStop = element('can-monitor-stop');
const monitorDownload = element('can-monitor-download');
const monitorOutput = element('can-monitor-output');
const monitorStorageKey = 'autodiaghub:can-monitor-filters:v2';
const monitorDisplayLimit = 200;
const monitorCaptureLimit = 10000;
const historyMode = element('history-mode');
const historyEcu = element('history-ecu');
const historyVehicle = element('history-vehicle');
const historyList = element('history-list');
const historyBaseline = element('history-baseline');
const historyDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const historyDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
const historyTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const currentMode = () => modes.find(({ id }) => id === modePicker.value);

for (const mode of modes) {
  const label = '$' + mode.id + ' · ' + mode.title;
  modePicker.add(new Option(label, mode.id));
  if (!mode.infoOnly) historyMode.add(new Option(label, mode.id));
}
for (const [number, label] of obdProtocols) adapterTestProtocol.add(new Option(label, number));
adapterTestProtocol.value = '6';
historyMode.add(new Option('PSA ECU snapshots', 'PSA'));
historyMode.add(new Option('PSA ECU scans', 'PSA-SCAN'));
historyMode.add(new Option('PSA fault-code batches', 'PSA-DTCS'));
historyMode.add(new Option('PSA dashboard readings', 'PSA-LIVE'));
modePicker.value = '03';
for (let slot = 0; slot < 8; slot++) {
  const mask = (1 << slot).toString(16).toUpperCase().padStart(2, '0');
  sensor.add(new Option('Slot ' + (slot + 1) + ' ($' + mask + ')', mask));
}

const canConnectBle = Boolean(globalThis.isSecureContext && navigator.bluetooth?.requestDevice);
const canConnectSerial = Boolean(globalThis.isSecureContext && navigator.serial?.requestPort);
let session;
let monitorAdapter;
let stopMonitor;
let monitorCapture = [];
let busy = false;
let closing = false;
let pendingReading;
let savedReadings = [];
let selectedHistoryKey;
let obdReadTime;
let psaView;
let offlineRegistration;
let latestSessionTrace;
let traceStorageFailed = false;

function status(id, message, tone = 'idle') {
  const field = element(id);
  field.textContent = message;
  field.dataset.tone = tone;
}

function reportVehicleReply() {
  status('vehicle-status', 'Vehicle replied', 'ready');
}

function renderReadTime(id, time, label) {
  const field = element(id);
  field.hidden = time === undefined;
  if (field.hidden) {
    field.removeAttribute('datetime');
    field.textContent = '';
    return;
  }
  field.dateTime = new Date(time).toISOString();
  field.textContent = label + ' · ' + historyDate.format(time);
}

function renderSessionTrace() {
  const count = latestSessionTrace?.exchanges.length || 0;
  element('session-trace').hidden = !count;
  sessionDownload.disabled = busy || !count;
  element('session-replay').disabled = element('replay-latest').disabled = busy || !count;
  if (!count) return;
  const label = session ? 'Current session' : 'Last session';
  status('session-trace-info', [label, historyDate.format(new Date(latestSessionTrace.startedAt)),
    count + (count === 1 ? ' command' : ' commands'),
    traceStorageFailed ? 'Available until this page closes' : ''].filter(Boolean).join(' · '));
}

function restoreSessionTrace() {
  try {
    latestSessionTrace = readSessionTrace(localStorage);
  } catch {
    latestSessionTrace = null;
  }
}

function persistSessionTrace(trace = latestSessionTrace) {
  if (!trace?.exchanges.length) return;
  try {
    saveSessionTrace(localStorage, trace);
    traceStorageFailed = false;
  } catch {
    traceStorageFailed = true;
  }
}

function renderControls() {
  connect.hidden = Boolean(session) || (!canConnectBle && canConnectSerial);
  connect.disabled = busy || closing || !canConnectBle;
  connectSerial.hidden = Boolean(session) || !canConnectSerial;
  connectSerial.disabled = busy || closing || !canConnectSerial;
  service.disabled = serialBaud.disabled = busy || closing || Boolean(session);
  disconnect.hidden = !session;
  element('vehicle-status').hidden = !session;
  health.disabled = busy || !session;
  capabilityCheck.disabled = multiframeCheck.disabled = health.disabled;
  generalAdapterRead.disabled = adapterTestProtocol.disabled = adapterTestProtocolRun.disabled = health.disabled;
  monitorStart.disabled = busy || !session;
  monitorStop.disabled = !stopMonitor;
  const allFrames = monitorMode.value === 'all';
  element('can-monitor-filter').hidden = element('can-monitor-presets-field').hidden = allFrames;
  element('can-monitor-all-help').hidden = !allFrames;
  monitorMode.disabled = busy;
  monitorInput.disabled = monitorPresets.disabled = busy || allFrames;
  monitorSave.hidden = monitorDelete.hidden = allFrames;
  monitorSave.disabled = busy || allFrames;
  monitorDelete.disabled = busy || allFrames || !monitorPresets.value;
  commandRun.disabled = busy || !session;
  commandAllowStateChanges.disabled = commandRun.disabled;
  commandInput.disabled = busy;
  refreshButton.disabled = busy || closing || !offlineRegistration;
  renderSessionTrace();
  const mode = currentMode();
  scan.disabled = busy || !session || mode.infoOnly;
  discover.disabled = busy || !session || !mode.identifier;
  readAll.disabled = discover.disabled;
  for (const field of [modePicker, identifier, frame, sensor, supportedPicker]) field.disabled = busy;
  psaView?.update(Boolean(session), busy);
}

function clearScanResults() {
  codes.replaceChildren();
  codes.hidden = true;
  values.replaceChildren();
  values.hidden = true;
  obdReadTime = undefined;
  renderReadTime('obd-read-time');
  pendingReading = undefined;
  element('save-actions').hidden = true;
  saveButton.disabled = false;
  status('save-status', '');
}

function clearSupported() {
  supportedPicker.replaceChildren();
  element('supported-field').hidden = true;
}

function showScanPrompt() {
  status('scan-status', currentMode().infoOnly || session ? '' : 'Connect an adapter to read this mode.');
}

function showMode() {
  const mode = currentMode();
  element('mode-description').textContent = mode.description;
  element('mode-fields').hidden = !mode.identifier;
  element('frame-field').hidden = mode.id !== '02';
  element('sensor-field').hidden = mode.id !== '05';
  element('identifier-label').textContent = mode.identifier ? mode.identifier + ' (hex)' : 'Identifier (hex)';
  identifier.value = mode.defaultId || '';
  scan.hidden = Boolean(mode.infoOnly);
  discover.hidden = !mode.identifier;
  readAll.hidden = !mode.identifier;
  scan.textContent = mode.troubleCodes ? 'Read ' + mode.title.toLowerCase() : 'Read value';
  clearScanResults();
  clearSupported();
  showScanPrompt();
  renderControls();
}

function resetReadings() {
  status('vehicle-status', 'Vehicle reply not yet checked');
  element('firmware').textContent = '—';
  element('adapter-id').textContent = '—';
  element('voltage').textContent = '—';
  element('vehicle').textContent = 'Not checked';
  element('protocol').textContent = '—';
  element('vehicle-reply').textContent = '—';
  clearSupported();
  status('health-status', 'Connect an adapter to check its health.');
  if (obdReadTime === undefined) showScanPrompt();
  else renderReadTime('obd-read-time', obdReadTime, 'Last reading · disconnected');
}

function showDisconnected(endedSession, error) {
  if (session !== endedSession) return;
  latestSessionTrace.endedAt = new Date().toISOString();
  latestSessionTrace.endReason = error?.message || 'Disconnected by user';
  session = undefined;
  monitorAdapter = undefined;
  commandAllowStateChanges.checked = false;
  closing = true;
  endedSession.close().finally(() => {
    closing = false;
    renderControls();
  });
  persistSessionTrace();
  resetReadings();
  psaView.disconnectSession();
  status('connection-status', error?.message || 'Adapter disconnected', error ? 'error' : 'idle');
  renderControls();
}

async function runOperation(target, pendingMessage, operation) {
  if (busy || !session) return;
  const active = session;
  const trace = latestSessionTrace;
  const entry = {
    name: pendingMessage.replace(/…$/, ''),
    startedAt: new Date().toISOString(),
    firstExchange: trace.exchanges.length,
  };
  if (target.startsWith('psa-')) entry.context = psaView.traceContext(target !== 'psa-status');
  if (target === 'scan-status') entry.context = profileForReading();
  trace.operations.push(entry);
  busy = true;
  renderControls();
  status(target, pendingMessage);
  try {
    const reading = await operation(active);
    if (reading) {
      const { exchanges, ...snapshot } = reading;
      entry.reading = snapshot;
    }
  } catch (error) {
    entry.error = error?.message ?? String(error);
    if (session === active) {
      const tone = error.kind === 'unsupported' || error.kind === 'unconfirmed' ? 'idle' : 'error';
      status(target, error.message || 'The request failed.', tone);
    }
  } finally {
    entry.finishedAt = new Date().toISOString();
    entry.exchangeCount = trace.exchanges.length - entry.firstExchange;
    persistSessionTrace(trace);
    busy = false;
    renderControls();
  }
}

element('adapter-command-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (commandRun.disabled) return;
  const input = commandInput.value;
  const allowStateChanges = commandAllowStateChanges.checked;
  commandAllowStateChanges.checked = false;
  commandOutput.replaceChildren();
  commandOutput.hidden = true;
  runOperation('adapter-command-status', 'Running raw diagnostic commands…', async (active) => {
    await runCanCommandBatch(active, input, (command, response, error) => {
      const reply = response?.replace(/\r\n?/g, '\n').trim();
      commandOutput.append(['> ' + command, reply, error].filter(Boolean).join('\n') + '\n\n');
      commandOutput.hidden = false;
    }, { allowStateChanges });
    status('adapter-command-status', 'Command sequence complete. Replies are in the session trace.', 'ready');
  });
});

async function checkHealth(includeVehicle) {
  await runOperation('health-status', includeVehicle ? 'Checking adapter and vehicle…' : 'Checking adapter…', async (active) => {
    const result = await readAdapterHealth(active);
    if (session !== active) return;
    element('firmware').textContent = result.version || 'Not reported';
    element('adapter-id').textContent = result.identification || 'No identification returned';
    element('voltage').textContent = result.voltage || 'Not reported';
    const adapterComplete = Boolean(result.version && result.voltage);
    if (!includeVehicle) {
      status('health-status', adapterComplete ? '' :
        'The adapter did not report every value.');
      return;
    }

    const vehicle = element('vehicle');
    const protocol = element('protocol');
    const reply = element('vehicle-reply');
    vehicle.textContent = 'Checking…';
    protocol.textContent = '—';
    reply.textContent = '—';
    status('health-status', 'Checking vehicle communication…');
    let report;
    try {
      report = await readVehicleHealth(active);
    } catch (error) {
      if (session === active) vehicle.textContent = 'Not confirmed';
      throw error;
    }
    if (session !== active) return;
    reportVehicleReply();
    vehicle.textContent = report.replies.length + (report.replies.length === 1 ? ' reply' : ' replies');
    const { code, description } = report.protocol;
    protocol.textContent = description === 'Protocol ' + code ? description : description + ' · ' + code;
    reply.textContent = report.replies.join(' / ');
    status('health-status', adapterComplete ? 'Adapter and vehicle details read.' :
      'Vehicle replied. The adapter did not report every value.', 'ready');
  });
}

async function connectAdapter(transport) {
  if (busy || closing || session) return;
  const serial = transport === 'serial';
  const baudRate = serialBaud.valueAsNumber;
  busy = true;
  renderControls();
  status('connection-status', serial ? 'Select your adapter’s serial port…' : 'Select your ELM327 adapter…');
  try {
    let traced;
    const onDisconnect = (_ended, error) => {
      if (traced) showDisconnected(traced, error);
    };
    let adapter;
    if (serial) {
      adapter = await openSerialAdapter(navigator.serial, baudRate, onDisconnect);
    } else {
      const selected = await chooseAdapter(navigator.bluetooth, service.value.trim());
      status('connection-status', 'Connecting to the adapter…');
      adapter = await openAdapter(selected, onDisconnect);
    }
    if (adapter.closed) {
      await adapter.close();
      throw new Error('Adapter disconnected during setup.');
    }
    traced = traceSession(adapter, { timestamped: true });
    monitorAdapter = adapter;
    latestSessionTrace = createSessionTrace(adapter.name, traced.exchanges);
    latestSessionTrace.transport = transport;
    if (serial) latestSessionTrace.baudRate = baudRate;
    traceStorageFailed = false;
    session = traced;
    renderValues(element('adapter-capability-values'));
    status('adapter-capability-status', '');
    status('adapter-multiframe-status', '');
    renderValues(element('adapter-general-values'));
    renderValues(element('adapter-test-protocol-values'));
    status('adapter-general-status', '');
    status('adapter-test-protocol-status', '');
    status('connection-status', 'Adapter connected · ' + adapter.name, 'ready');
    status('health-status', 'Ready to check the adapter.');
    if (obdReadTime !== undefined) renderReadTime('obd-read-time', obdReadTime, 'Previous connection');
    showScanPrompt();
  } catch (error) {
    if (error.name === 'NotFoundError') {
      status('connection-status', serial ? 'No serial port selected or found.' : 'No adapter selected or found.');
    } else {
      status('connection-status', error.message || 'Could not connect to the adapter.', 'error');
    }
  } finally {
    busy = false;
    renderControls();
  }
  await checkHealth(false);
}

connect.addEventListener('click', () => connectAdapter('ble'));
connectSerial.addEventListener('click', () => connectAdapter('serial'));

disconnect.addEventListener('click', () => {
  if (session) showDisconnected(session);
});

health.addEventListener('click', () => checkHealth(true));
capabilityCheck.addEventListener('click', () => {
  if (capabilityCheck.disabled) return;
  const rows = [];
  renderValues(element('adapter-capability-values'));
  runOperation('adapter-capability-status', 'Testing adapter commands…', async active => {
    let accepted = 0;
    try {
      await testAdapterCapabilities(active, ({ label, command, outcome, reply }) => {
        if (outcome === 'Accepted') accepted++;
        rows.push({ label: label + ' · ' + command, value: outcome + ' · ' + reply });
        renderValues(element('adapter-capability-values'), rows);
      });
    } catch (error) {
      status('adapter-capability-status', error.message, 'error');
      throw error;
    }
    status('adapter-capability-status', accepted + ' of ' + rows.length + ' adapter commands accepted.');
  });
});
multiframeCheck.addEventListener('click', () => {
  if (multiframeCheck.disabled) return;
  runOperation('adapter-multiframe-status', 'Requesting OBD-II calibration ID…', async active => {
    let lengths;
    try {
      lengths = await verifyAdapterMultiframe(active);
    } catch (error) {
      status('adapter-multiframe-status', 'Inconclusive · ' + error.message);
      return;
    }
    reportVehicleReply();
    status('adapter-multiframe-status', 'Multi-frame CAN reply verified · ' + lengths.join(', ') + ' payload bytes', 'ready');
  });
});

generalAdapterRead.addEventListener('click', () => {
  if (generalAdapterRead.disabled) return;
  const rows = [];
  renderValues(element('adapter-general-values'));
  runOperation('adapter-general-status', 'Reading adapter details…', async active => {
    try {
      await readGeneralAdapterDetails(active, row => {
        rows.push(row);
        renderValues(element('adapter-general-values'), rows);
      });
    } catch (error) {
      status('adapter-general-status', error.message, 'error');
      throw error;
    }
    status('adapter-general-status', '');
  });
});

adapterTestProtocolRun.addEventListener('click', () => {
  if (adapterTestProtocolRun.disabled) return;
  const selected = adapterTestProtocol.value;
  renderValues(element('adapter-test-protocol-values'));
  runOperation('adapter-test-protocol-status', 'Testing OBD-II protocol ' + selected + '…', async active => {
    try {
      const { protocol, replies } = await testVehicleProtocol(active, selected);
      renderValues(element('adapter-test-protocol-values'), [
        { label: 'Protocol ' + protocol.code, value: protocol.description },
        { label: 'PID $00 replies', value: replies.join(' / ') },
      ]);
      reportVehicleReply();
      status('adapter-test-protocol-status', 'Vehicle reply verified.', 'ready');
    } catch (error) {
      status('adapter-test-protocol-status', 'Protocol ' + selected + ' could not be verified · ' + error.message);
    }
  });
});

function parseMonitorFilters(stored) {
  const filters = JSON.parse(stored);
  return Array.isArray(filters) ? filters.filter(filter => typeof filter === 'string') : [];
}

function savedMonitorFilters() {
  const stored = localStorage.getItem(monitorStorageKey);
  if (stored !== null) return parseMonitorFilters(stored);
  return [...new Set([
    ...parseMonitorFilters(localStorage.getItem('autodiaghub:can-monitor-filters:v1')),
    ...parseMonitorFilters(localStorage.getItem('autodiaghub:can-monitor-filters:v1:selected')),
  ])];
}

function renderMonitorFilters(selected = '') {
  monitorPresets.replaceChildren(new Option('Choose a saved filter', ''),
    ...savedMonitorFilters().map(filter => new Option(filter, filter)));
  monitorPresets.value = selected;
  if (!monitorPresets.value) monitorPresets.selectedIndex = 0;
  renderControls();
}

try {
  renderMonitorFilters();
} catch {
  // Monitoring also works when filter storage is unavailable.
}
monitorPresets.addEventListener('change', () => {
  if (monitorPresets.value) monitorInput.value = monitorPresets.value;
  renderControls();
});
monitorMode.addEventListener('change', renderControls);
monitorSave.addEventListener('click', () => {
  try {
    const filter = monitorIds(monitorInput.value).join(', ');
    const filters = [...new Set([...savedMonitorFilters(), filter])];
    localStorage.setItem(monitorStorageKey, JSON.stringify(filters));
    renderMonitorFilters(filter);
    monitorInput.value = filter;
    status('can-monitor-status', 'Filter saved.');
  } catch (error) {
    status('can-monitor-status', error.message, 'error');
  }
});
monitorDelete.addEventListener('click', () => {
  try {
    localStorage.setItem(monitorStorageKey, JSON.stringify(savedMonitorFilters().filter(filter => filter !== monitorPresets.value)));
    renderMonitorFilters();
    status('can-monitor-status', 'Saved filter deleted.');
  } catch (error) {
    status('can-monitor-status', error.message, 'error');
  }
});

element('can-monitor-form').addEventListener('submit', event => {
  event.preventDefault();
  if (monitorStart.disabled) return;
  let ids;
  try {
    ids = monitorMode.value === 'all' ? null : monitorIds(monitorInput.value);
  } catch (error) {
    status('can-monitor-status', error.message, 'error');
    return;
  }
  const adapter = monitorAdapter;
  const frames = [];
  monitorCapture = frames;
  let paint;
  const render = () => {
    paint = undefined;
    monitorOutput.textContent = frames.slice(-monitorDisplayLimit).map(({ timestamp, id, data, remote }) =>
      timestamp.slice(11) + '  ' + id + '  ' + (remote ? 'RTR' : data)).join('\n');
    monitorOutput.hidden = monitorDownload.disabled = !frames.length;
  };
  const stopAtLimit = () => {
    if (frames.length !== monitorCaptureLimit || !stopMonitor) return;
    monitorStop.disabled = true;
    status('can-monitor-status', 'Capture limit reached. Stopping monitor…');
    stopMonitor();
  };
  runOperation('can-monitor-status', 'Starting passive monitor…', async active => {
    render();
    try {
      await monitorCanBus(active, adapter, {
        ids,
        onStart(stop) {
          stopMonitor = stop;
          monitorStop.disabled = false;
          status('can-monitor-status', 'Listening for CAN frames…');
          stopAtLimit();
        },
        onFrame(frame) {
          if (frames.length === monitorCaptureLimit) return;
          frames.push({ timestamp: new Date().toISOString(), ...frame });
          paint ??= requestAnimationFrame(render);
          stopAtLimit();
        },
      });
      status('can-monitor-status', (frames.length === monitorCaptureLimit ? 'Capture limit reached' : 'Monitor ended') +
        ' · ' + frames.length + ' CAN frames captured' +
        (frames.length > monitorDisplayLimit ? ' · Showing the last ' + monitorDisplayLimit : ''));
    } catch (error) {
      status('can-monitor-status', error.message, 'error');
      throw error;
    } finally {
      if (paint !== undefined) cancelAnimationFrame(paint);
      render();
      stopMonitor = undefined;
      monitorStop.disabled = true;
    }
  });
});
monitorStop.addEventListener('click', () => {
  if (!stopMonitor) return;
  monitorStop.disabled = true;
  status('can-monitor-status', 'Stopping monitor…');
  stopMonitor();
});
monitorDownload.addEventListener('click', () => downloadFile(monitorCaptureFile(monitorCapture)));

modePicker.addEventListener('change', showMode);
for (const field of [frame, sensor]) {
  field.addEventListener('input', () => {
    clearScanResults();
    clearSupported();
    showScanPrompt();
  });
}
identifier.addEventListener('input', () => {
  clearScanResults();
  supportedPicker.value = identifier.value.trim().toUpperCase();
  showScanPrompt();
});
supportedPicker.addEventListener('change', () => {
  if (supportedPicker.value) identifier.value = supportedPicker.value;
  clearScanResults();
  showScanPrompt();
});

function renderCodes(list, items = []) {
  list.replaceChildren();
  for (const code of items) {
    const item = document.createElement('li');
    const value = document.createElement('code');
    value.textContent = code;
    item.append(value);
    list.append(item);
  }
  list.hidden = items.length === 0;
}

function renderValues(list, rows = []) {
  list.replaceChildren();
  for (const entry of rows) {
    const line = document.createElement('div');
    const label = document.createElement('dt');
    const value = document.createElement('dd');
    label.textContent = entry.label;
    appendFaultSummary(value, entry.value);
    const characteristic = faultCharacteristic(entry);
    if (characteristic) {
      const field = document.createElement('span');
      field.className = 'fault-characteristic';
      field.textContent = 'Characteristic · ' + characteristic;
      value.append(field);
    }
    line.append(label, value);
    list.append(line);
  }
  list.hidden = rows.length === 0;
}

function displayResult(result, mode) {
  if (result.codes) {
    renderCodes(codes, result.codes);
    const count = result.codes.length;
    const name = mode.title.toLowerCase();
    const message = count === 0 ? 'No ' + name + ' returned.' :
      count + ' ' + (count === 1 ? name.slice(0, -1) : name) + ' found.';
    status('scan-status', message, 'ready');
    return;
  }
  if (result.supported) {
    supportedPicker.replaceChildren(new Option('Choose an identifier', ''));
    for (const id of result.supported) {
      const hex = id.toString(16).toUpperCase().padStart(2, '0');
      const name = identifierName(mode.id, id);
      supportedPicker.add(new Option('$' + hex + (name ? ' · ' + name : ''), hex));
    }
    element('supported-field').hidden = result.supported.length === 0;
    if (result.rows) {
      renderValues(values, result.rows);
      const message = result.successful + ' of ' + result.supported.length + ' supported identifiers read.';
      status('scan-status', [message, result.note].filter(Boolean).join(' '),
        result.note || result.successful !== result.supported.length ? 'idle' : 'ready');
      return;
    }
    const count = result.supported.length;
    const message = count === 0 ? 'No supported data identifiers reported.' :
      count + (count === 1 ? ' supported identifier reported.' : ' supported identifiers reported.');
    status('scan-status', [message, result.note].filter(Boolean).join(' '), result.note ? 'idle' : 'ready');
    return;
  }
  renderValues(values, result.rows);
  status('scan-status', 'Read complete.', 'ready');
}

function profileForReading() {
  try {
    return psaView?.profileMetadata() ?? activeVehicleProfileMetadata(localStorage);
  } catch {
    return {};
  }
}

function runScan(action) {
  const mode = currentMode();
  if (mode.infoOnly) return;
  const selection = {
    modeId: mode.id,
    identifier: identifier.value.trim().toUpperCase(),
    extra: mode.id === '05' ? sensor.value : frame.value.trim().toUpperCase(),
    discover: action === 'discover',
    readAll: action === 'all',
  };
  const message = action === 'read' ? 'Reading mode $' + mode.id + '…' : 'Finding supported identifiers…';
  const profile = profileForReading();
  return runOperation('scan-status', message, async (active) => {
    if (obdReadTime !== undefined) renderReadTime('obd-read-time', obdReadTime, 'Last reading');
    if (action !== 'read') clearSupported();
    const vehicle = element('vehicle');
    const previousVehicleState = vehicle.textContent;
    vehicle.textContent = 'Checking…';
    const traced = traceSession(active);
    let result;
    try {
      result = await readGeneralOBD(traced, selection, (done, total) => {
        if (session === active) status('scan-status', 'Read ' + done + ' of ' + total + ' identifiers…');
      });
    } catch (error) {
      if (session === active) {
        clearScanResults();
        vehicle.textContent = error.kind === 'unsupported' ? 'Responded' : previousVehicleState;
        if (error.kind === 'unsupported') reportVehicleReply();
      }
      throw error;
    }
    if (session !== active) return;
    clearScanResults();
    reportVehicleReply();
    vehicle.textContent = 'Responded';
    element('protocol').textContent = result.protocol;
    displayResult(result, mode);
    obdReadTime = Date.now();
    renderReadTime('obd-read-time', obdReadTime, 'Read at');
    pendingReading = makeReading(selection, { ...result, exchanges: traced.exchanges }, obdReadTime);
    if (pendingReading) Object.assign(pendingReading, profile);
    element('save-actions').hidden = !pendingReading;
    return pendingReading;
  });
}

scan.addEventListener('click', () => runScan('read'));
discover.addEventListener('click', () => runScan('discover'));
readAll.addEventListener('click', () => runScan('all'));

let vehicleNames = new Map();
const savedVehicleName = reading => vehicleNames.get(reading.vehicleProfileId) || reading.vehicleProfileName;

function readingLabel(reading) {
  const vehicle = savedVehicleName(reading) || reading.vehicle;
  if (reading.modeId === 'PSA-LIVE') return [vehicle, reading.variant, 'Dashboard reading'].join(' · ');
  if (reading.modeId === 'PSA-DTCS') return [vehicle, reading.variant, 'Fault-code batch'].join(' · ');
  if (reading.modeId === 'PSA-SCAN') {
    return [vehicle, reading.variant, reading.pinPair && 'Pins ' + reading.pinPair,
      'Scan ' + reading.outcome].filter(Boolean).join(' · ');
  }
  if (reading.modeId === 'PSA') {
    return [vehicle, reading.variant, reading.ecu, reading.model].join(' · ');
  }
  const mode = modes.find(({ id }) => id === reading.modeId);
  const name = reading.identifier && identifierName(mode.id, Number.parseInt(reading.identifier, 16));
  const parts = ['$' + mode.id + ' ' + mode.title];
  if (reading.batch) parts.push('All supported identifiers');
  if (reading.identifier) parts.push(mode.identifier + ' $' + reading.identifier);
  if (name) parts.push(name);
  if (reading.extra) parts.push((mode.id === '02' ? 'Frame $' : 'Sensor mask $') + reading.extra);
  if (vehicle) parts.unshift(vehicle);
  return parts.join(' · ');
}

function drawTrend(trend) {
  const figure = element('history-trend');
  figure.hidden = !trend;
  if (!trend) return;
  const { points, label, unit } = trend;
  const samples = points.map(({ value }) => value);
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  element('trend-label').textContent = label + ' over time · ' + min + ' to ' + max + ' ' + unit;
  element('trend-unit').textContent = 'Value (' + unit + ')';
  const table = element('trend-values');
  table.replaceChildren();
  for (const point of points) {
    const line = table.insertRow();
    line.insertCell().textContent = historyDate.format(point.time);
    line.insertCell().textContent = point.value + ' ' + unit;
  }

  const canvas = element('trend-canvas');
  const context = canvas.getContext('2d');
  canvas.hidden = !context;
  if (!context) return;
  const { width, height } = canvas;
  const padding = 22;
  const elapsed = points[points.length - 1].time - points[0].time;
  const positions = points.map(({ time, value }, index) => [
    padding + (width - 2 * padding) * (elapsed ? (time - points[0].time) / elapsed : index / (points.length - 1)),
    height - padding - (height - 2 * padding) * (max === min ? .5 : (value - min) / (max - min)),
  ]);
  context.clearRect(0, 0, width, height);
  context.strokeStyle = '#66777e';
  context.lineWidth = 2;
  context.beginPath();
  context.moveTo(padding, padding);
  context.lineTo(padding, height - padding);
  context.lineTo(width - padding, height - padding);
  context.stroke();
  context.strokeStyle = context.fillStyle = '#92ebcb';
  context.lineWidth = 4;
  context.beginPath();
  context.moveTo(...positions[0]);
  for (const position of positions.slice(1)) context.lineTo(...position);
  context.stroke();
  for (const [x, y] of positions) {
    context.beginPath();
    context.arc(x, y, 5, 0, Math.PI * 2);
    context.fill();
  }
}

function savedRawReplies(reading) {
  return reading?.exchanges?.flatMap(({ request, response }) =>
    !request.startsWith('AT') && typeof response === 'string' ? [response] : []) || [];
}

function showSavedReading() {
  const selected = savedReadings.find(({ key }) => key === selectedHistoryKey);
  element('history-result').hidden = !selected;
  if (!selected) return;
  element('history-result-title').textContent = selected.modeId === 'PSA-SCAN' ? 'Saved scan' : 'Saved reading';
  renderReadTime('history-read-time', selected.time, 'Read at');
  const label = [readingLabel(selected), selected.protocol];
  if (selected.modeId === 'PSA-SCAN') {
    label.push(scanSummary(selected));
    if (selected.firmware && selected.firmware !== '—') label.push('Firmware ' + selected.firmware);
  }
  if (selected.codes?.length === 0) label.push('No trouble codes returned');
  element('history-meta').textContent = label.join(' · ');
  renderCodes(element('history-codes'), selected.codes);
  renderValues(element('history-values'), selected.modeId === 'PSA-SCAN' ? scanRows(selected) : selected.rows);
  renderPsaExplanations(element('history-explanations'), selected.explanations, renderValues);
  drawTrend(trendFor(savedReadings, selected));
  const compare = element('history-scan-compare');
  compare.hidden = selected.modeId !== 'PSA-SCAN';
  if (!compare.hidden) {
    const baselineKey = historyBaseline.value;
    const earlier = scanBaselines(savedReadings, selected);
    historyBaseline.replaceChildren(new Option('Choose an earlier scan', ''));
    for (const scan of earlier) {
      historyBaseline.add(new Option(historyDate.format(scan.time) + ' · ' + readingLabel(scan), scan.key));
    }
    if (earlier.some(({ key }) => key === baselineKey)) historyBaseline.value = baselineKey;
    historyBaseline.disabled = !earlier.length;
    showScanComparison();
  }
  const raw = rawExchangeFile(selected);
  const download = element('history-download');
  download.hidden = !raw;
  download.textContent = selected.modeId === 'PSA-SCAN' ? 'Download scan' : 'Download raw exchange';
  element('history-download-report').hidden = !supportsPsaReport(selected);
  element('history-no-exchange').hidden = Boolean(raw);
  const details = element('history-raw');
  details.hidden = !raw;
  details.open = false;
  element('history-raw-text').textContent = raw?.contents || '';
  element('history-copy').hidden = !savedRawReplies(selected).length;
  element('history-raw-copy').hidden = true;
  status('history-copy-status', '');
}

function showScanComparison() {
  const previous = savedReadings.find(({ key }) => key === historyBaseline.value);
  const selected = savedReadings.find(({ key }) => key === selectedHistoryKey);
  const changes = previous && selected ? compareScans(previous, selected) : [];
  renderValues(element('history-changes'), changes);
  const message = historyBaseline.disabled ? 'Save another scan of this vehicle profile to compare.' :
    previous ? changes.length ? '' : 'No changes in scan results or comparable fault codes.' : '';
  status('history-compare-status', message);
}

let hasCachedScans = false;
const historyVehicleKey = (reading) => reading.vehicleProfileId ? 'profile:' + reading.vehicleProfileId : 'unassigned';

function renderHistory(preferred = selectedHistoryKey) {
  const previousVehicle = historyVehicle.value;
  const vehicles = new Map(savedReadings.map(reading => [historyVehicleKey(reading), savedVehicleName(reading) || 'Unassigned readings']));
  historyVehicle.replaceChildren(new Option('All vehicles', ''),
    ...[...vehicles].map(([id, name]) => new Option(name, id)));
  if (vehicles.has(previousVehicle)) historyVehicle.value = previousVehicle;
  historyVehicle.disabled = vehicles.size === 0;
  const matchingMode = savedReadings.filter(reading => (!historyMode.value || reading.modeId === historyMode.value) &&
    (!historyVehicle.value || historyVehicleKey(reading) === historyVehicle.value));
  const ecus = [...new Set(matchingMode.map(({ ecu }) => ecu).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const preferredEcu = historyEcu.value;
  historyEcu.replaceChildren(new Option('All ECUs', ''));
  for (const ecu of ecus) historyEcu.add(new Option(ecu, ecu));
  if (ecus.includes(preferredEcu)) historyEcu.value = preferredEcu;
  historyEcu.disabled = !ecus.length;
  const filtered = matchingMode.filter(({ ecu }) => !historyEcu.value || ecu === historyEcu.value);
  selectedHistoryKey = filtered.some(({ key }) => key === preferred) ? preferred : filtered[0]?.key;
  historyList.replaceChildren();
  let day;
  let list;
  for (const reading of filtered) {
    const date = historyDay.format(reading.time);
    if (date !== day) {
      day = date;
      const group = document.createElement('section');
      const heading = document.createElement('h2');
      heading.textContent = date;
      list = document.createElement('ul');
      group.append(heading, list);
      historyList.append(group);
    }
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.reading = reading.key;
    button.setAttribute('aria-current', String(reading.key === selectedHistoryKey));
    const time = document.createElement('time');
    time.dateTime = new Date(reading.time).toISOString();
    time.textContent = historyTime.format(reading.time);
    button.append(readingLabel(reading), time);
    item.append(button);
    list.append(item);
  }
  historyList.hidden = !filtered.length;
  element('history-controls').hidden = savedReadings.length === 0;
  element('history-clear').disabled = !savedReadings.length && !hasCachedScans;
  element('history-export').disabled = !savedReadings.length;
  status('history-status', filtered.length ? '' :
    savedReadings.length ? 'No saved readings match these filters.' : 'No saved readings yet.');
  showSavedReading();
}

function loadHistory(preferred) {
  try {
    savedReadings = listReadings(localStorage);
    vehicleNames = new Map(listVehicleProfiles(localStorage).map(({ id, name }) => [id, name]));
    hasCachedScans = hasReusablePsaScans(localStorage);
    renderHistory(preferred);
  } catch {
    savedReadings = [];
    vehicleNames = new Map();
    hasCachedScans = false;
    renderHistory();
    status('history-status', 'Browser storage is unavailable.', 'error');
  }
  psaView?.refreshScanReuse(savedReadings);
  psaView?.showEcuHistory();
}

function persistReading(reading, statusId) {
  let key;
  try {
    key = saveReading(localStorage, reading);
  } catch {
    status(statusId, 'Could not save this reading. Browser storage may be unavailable or full.', 'error');
    return false;
  }
  if (historyMode.value && historyMode.value !== reading.modeId) historyMode.value = '';
  if (historyEcu.value && historyEcu.value !== reading.ecu) historyEcu.value = '';
  if (historyVehicle.value && historyVehicle.value !== historyVehicleKey(reading)) historyVehicle.value = '';
  status(statusId, 'Saved on this device.', 'ready');
  loadHistory(key);
  return true;
}

saveButton.addEventListener('click', () => {
  if (pendingReading && !saveButton.disabled && persistReading(pendingReading, 'save-status')) {
    saveButton.disabled = true;
  }
});

historyMode.addEventListener('change', () => renderHistory());
historyEcu.addEventListener('change', () => renderHistory());
historyVehicle.addEventListener('change', () => renderHistory());
historyList.addEventListener('click', ({ target }) => {
  const button = target.closest('button[data-reading]');
  if (!button) return;
  selectedHistoryKey = button.dataset.reading;
  for (const item of historyList.querySelectorAll('button')) item.setAttribute('aria-current', String(item === button));
  showSavedReading();
  element('history-result-title').focus();
});
historyBaseline.addEventListener('change', showScanComparison);
function downloadFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(new Blob([file.contents], { type: file.type || 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
sessionDownload.addEventListener('click', () => downloadFile(sessionTraceFile(latestSessionTrace)));

const replayOperation = element('replay-operation');
const replaySave = element('replay-save');
const replayFile = element('replay-file');
const replayImport = element('replay-import');
const replayBrowse = element('replay-browse');
let replayAdapter;
let sessionOperations = [];
let selectedReplayEntry;
let replayReading;
let replayCatalog;
let browsingReplay = false;
let browseAfterImport = false;
const savedReplayEntries = new WeakSet();

async function recoverEntry(entry) {
  let catalog;
  if (needsReplayCatalog(entry)) {
    try {
      replayCatalog ??= fetch(new URL('./psa/catalog.json', import.meta.url)).then((response) => {
        if (!response.ok) throw new Error('PSA-RE definitions unavailable.');
        return response.json();
      });
      catalog = await replayCatalog;
    } catch {
      replayCatalog = undefined;
    }
  }
  return recoverReplayReading(entry, catalog, replayAdapter);
}

function replayOperationLabel(entry, index) {
  const ecu = typeof entry.context?.ecu === 'string' ? ' · ' + entry.context.ecu : '';
  return (index + 1) + '. ' + replayOperationName(entry) + ecu + ' · ' + historyTime.format(new Date(entry.startedAt));
}

async function showReplayOperation() {
  const entry = sessionOperations[replayOperation.selectedIndex];
  selectedReplayEntry = entry;
  replayReading = undefined;
  replaySave.hidden = true;
  status('replay-save-status', '');
  status('replay-result-status', '');
  renderValues(element('replay-values'));
  renderPsaExplanations(element('replay-explanations'), [], renderValues);
  element('replay-raw').textContent = replayRawText(entry.exchanges);
  const reading = await recoverEntry(entry);
  if (selectedReplayEntry !== entry) return;
  replayReading = reading;
  element('replay-raw-details').open = !reading;
  if (reading) {
    renderValues(element('replay-values'), replayPreview(reading));
    renderPsaExplanations(element('replay-explanations'), reading.explanations, renderValues);
    replaySave.hidden = false;
    replaySave.disabled = savedReplayEntries.has(entry);
    status('replay-result-status', 'Result recovered from the trace.', 'ready');
  } else {
    status('replay-result-status', entry.error || 'Raw trace available for this operation.');
  }
}

function openReplay(trace) {
  selectedReplayEntry = undefined;
  sessionOperations = [];
  setRecordedMode(false);
  element('replay-result').hidden = true;
  try {
    sessionOperations = replayEntries(trace);
    if (!sessionOperations.length) throw new Error('The trace has no recorded operations.');
    replayAdapter = trace.adapter;
    replayOperation.replaceChildren(...sessionOperations.map((entry, index) =>
      new Option(replayOperationLabel(entry, index), index)));
    replayOperation.selectedIndex = sessionOperations.length - 1;
    element('replay-result').hidden = false;
    status('replay-status', replayAdapter + ' · ' + historyDate.format(new Date(trace.startedAt)));
    showReplayOperation();
    return true;
  } catch (error) {
    status('replay-status', error.message, 'error');
    return false;
  }
}

function openLatestReplay() {
  element('history-replay').open = true;
  openReplay(latestSessionTrace);
}

element('session-replay').addEventListener('click', () => {
  navigateSection('reading-history');
  openLatestReplay();
});
element('replay-latest').addEventListener('click', openLatestReplay);
replayOperation.addEventListener('change', showReplayOperation);
replayImport.addEventListener('click', () => {
  browseAfterImport = false;
  replayFile.click();
});
replayFile.addEventListener('change', async () => {
  const [file] = replayFile.files;
  const browse = browseAfterImport;
  browseAfterImport = false;
  if (!file) return;
  try {
    if (openReplay(JSON.parse(await file.text())) && browse) browseRecordedTabs();
  } catch {
    status('replay-status', 'Could not open this JSON trace file.', 'error');
  } finally {
    replayFile.value = '';
  }
});
replaySave.addEventListener('click', () => {
  saveReplayResult(selectedReplayEntry, replayReading, 'replay-save-status');
});

function saveReplayResult(entry, reading, statusId) {
  if (!reading || savedReplayEntries.has(entry) || !persistReading(reading, statusId)) return false;
  savedReplayEntries.add(entry);
  if (selectedReplayEntry === entry) replaySave.disabled = true;
  return true;
}

function mountRecordedTab(section) {
  const container = element(section + '-recorded');
  container.append(element('recorded-tab-template').content.cloneNode(true));
  const part = (name) => container.querySelector('[data-part="' + name + '"]');
  const action = (name) => container.querySelector('[data-action="' + name + '"]');
  const picker = part('operation');
  const ecuPicker = part('ecu');
  const save = action('save');
  const saveStatus = part('save-status');
  saveStatus.id = section + '-recorded-save-status';
  let selectedEntry;
  let selectedReading;

  function showScanEcu() {
    const scan = selectedReading;
    if (scan?.modeId !== 'PSA-SCAN') return;
    const selection = ecuPicker.value;
    const ecu = scan.ecus[Number.parseInt(selection, 10)];
    renderValues(part('values'), selection === 'detected' ? replayDetectedRows(scan) :
      scanRows(ecu ? { ecus: [ecu] } : scan));
    const identity = ecu?.identity;
    const rows = [];
    const matchedModel = identifiedPsaModelKey(identity);
    if (matchedModel) rows.push({ label: 'ECU model', value: matchedModel.split('/').pop() });
    if (typeof identity?.variant === 'string') rows.push({ label: 'Software variant', value: identity.variant });
    else if (matchedModel) rows.push({ label: 'Software variant', value: 'Unresolved' });
    const matchedReference = identity?.reference ?? identity?.modelMatch?.reference;
    if (typeof matchedReference === 'string') rows.push({ label: 'Reported reference', value: matchedReference });
    else if (matchedModel && Array.isArray(identity.references)) {
      for (const { reference } of identity.references.filter(item => item?.key === matchedModel && typeof item.reference === 'string')) {
        rows.push({ label: 'Reported reference', value: reference });
      }
    }
    renderValues(part('ecu-details'), rows);
  }

  async function showOperation() {
    const entry = picker.value === '' ? undefined : sessionOperations[Number(picker.value)];
    selectedEntry = entry;
    selectedReading = undefined;
    save.hidden = true;
    part('ecu-field').hidden = true;
    part('raw-panel').hidden = !entry;
    renderValues(part('values'));
    renderValues(part('ecu-details'));
    renderPsaExplanations(part('explanations'), [], renderValues);
    part('summary').textContent = replayAdapter;
    saveStatus.textContent = '';
    if (!entry) {
      part('status').textContent = 'This session has no operations for this tab.';
      return;
    }
    part('status').textContent = '';
    part('raw').textContent = replayRawText(entry.exchanges);
    const reading = await recoverEntry(entry);
    if (!browsingReplay || selectedEntry !== entry) return;
    selectedReading = reading;
    part('raw-panel').open = !reading;
    if (!reading) {
      part('status').textContent = entry.error || 'Raw trace available for this operation.';
      return;
    }
    part('summary').textContent = [readingLabel(reading), reading.protocol, historyDate.format(reading.time)].join(' · ');
    if (reading.modeId === 'PSA-SCAN') {
      ecuPicker.replaceChildren(new Option('Detected ECUs', 'detected'), new Option('All scanned ECUs', 'all'));
      reading.ecus.forEach(({ name, id }, index) => ecuPicker.add(new Option(name + ' (' + id + ')', index)));
      part('ecu-field').hidden = reading.ecus.length === 0;
      part('status').textContent = scanSummary(reading);
      showScanEcu();
    } else {
      renderValues(part('values'), replayPreview(reading));
      renderPsaExplanations(part('explanations'), reading.explanations, renderValues);
    }
    save.hidden = false;
    save.disabled = savedReplayEntries.has(entry);
  }

  picker.addEventListener('change', showOperation);
  ecuPicker.addEventListener('change', showScanEcu);
  save.addEventListener('click', () => {
    if (saveReplayResult(selectedEntry, selectedReading, saveStatus.id)) save.disabled = true;
  });
  action('trace').addEventListener('click', () => {
    if (selectedEntry) {
      replayOperation.selectedIndex = sessionOperations.indexOf(selectedEntry);
      showReplayOperation();
    }
    navigateSection('reading-history');
    element('history-replay').open = true;
  });
  action('live').addEventListener('click', () => {
    setRecordedMode(false);
    element('nav-' + section).focus({ preventScroll: true });
  });
  return {
    show(preferred) {
      picker.replaceChildren();
      sessionOperations.forEach((entry, index) => {
        if (replayDestination(entry) === section) picker.add(new Option(replayOperationLabel(entry, index), index));
      });
      if (replayDestination(preferred) === section) picker.value = sessionOperations.indexOf(preferred);
      part('operation-field').hidden = !picker.options.length;
      showOperation();
    },
    focus() { container.querySelector('h2').focus(); },
  };
}

const recordedTabs = { obd: mountRecordedTab('obd'), psa: mountRecordedTab('psa') };
function setRecordedMode(active) {
  browsingReplay = active;
  for (const section of Object.keys(recordedTabs)) {
    element(section + '-recorded').hidden = !active;
    element(section + '-live').hidden = active;
  }
  if (!active) psaView?.loadCatalog();
}

function browseRecordedTabs() {
  const preferred = sessionOperations[replayOperation.selectedIndex];
  if (!preferred) return;
  const destination = replayDestination(preferred) || replayDestination(sessionOperations.find(replayDestination));
  if (!destination) {
    status('replay-status', 'This trace has no OBD-II or PSA operations. You can still review its recorded commands.');
    return;
  }
  setRecordedMode(true);
  for (const tab of Object.values(recordedTabs)) tab.show(preferred);
  navigateSection(destination + '-section');
  recordedTabs[destination].focus();
}

replayBrowse.addEventListener('click', () => {
  if (sessionOperations.length) {
    browseRecordedTabs();
  } else if (latestSessionTrace?.exchanges.length) {
    if (openReplay(latestSessionTrace)) browseRecordedTabs();
  } else {
    browseAfterImport = true;
    replayFile.click();
  }
});

element('history-export').addEventListener('click', () => {
  try {
    const backup = historyBackupFile(localStorage);
    if (backup) {
      downloadFile(backup);
      status('history-transfer-status', 'History backup ready.', 'ready');
    } else {
      loadHistory();
      status('history-transfer-status', 'No saved readings to export.');
    }
  } catch {
    status('history-transfer-status', 'Could not export history from browser storage.', 'error');
  }
});
const historyFile = element('history-file');
const historyImport = element('history-import');
element('history-clear').addEventListener('click', () => {
  if (!window.confirm('Delete saved readings, fault-code batches, and reusable and saved scans from this browser? This cannot be undone.')) return;
  try {
    clearSavedReadings(localStorage);
    historyMode.value = '';
    historyEcu.value = '';
    status('history-transfer-status', 'Saved history cleared.', 'ready');
    historyImport.focus();
  } catch {
    status('history-transfer-status', 'Could not clear all saved history from browser storage.', 'error');
  } finally {
    loadHistory();
  }
});
historyImport.addEventListener('click', () => historyFile.click());
historyFile.addEventListener('change', async () => {
  const [file] = historyFile.files;
  if (!file) return;
  historyImport.disabled = true;
  status('history-transfer-status', 'Reading history backup…');
  try {
    const contents = await file.text();
    const { imported, skipped, remaining, firstKey } = importHistoryBackup(localStorage, contents);
    if (firstKey) {
      historyMode.value = '';
      historyEcu.value = '';
      loadHistory(firstKey);
    }
    const message = 'Imported ' + imported + (imported === 1 ? ' reading.' : ' readings.');
    const skippedMessage = skipped ? ' ' + skipped + ' already saved.' : '';
    const error = remaining ? ' Could not save ' + remaining + ' to browser storage. Check available space and retry.' : '';
    status('history-transfer-status', message + skippedMessage + error, remaining ? 'error' : 'ready');
  } catch (error) {
    status('history-transfer-status', error.message || 'Could not read the backup file.', 'error');
  } finally {
    historyFile.value = '';
    historyImport.disabled = false;
  }
});
element('history-download').addEventListener('click', () => {
  const reading = savedReadings.find(({ key }) => key === selectedHistoryKey);
  downloadFile(rawExchangeFile(reading));
});
element('history-download-report').addEventListener('click', () => {
  const reading = savedReadings.find(({ key }) => key === selectedHistoryKey);
  downloadFile(psaReportFile(reading));
});
element('history-copy').addEventListener('click', async () => {
  const key = selectedHistoryKey;
  const reading = savedReadings.find(item => item.key === key);
  const replies = savedRawReplies(reading);
  if (!replies.length) return;
  const copyText = replies.join('\n');
  try {
    await navigator.clipboard.writeText(copyText);
    if (selectedHistoryKey === key) status('history-copy-status', 'Raw replies copied.', 'ready');
  } catch {
    if (selectedHistoryKey !== key) return;
    const fallback = element('history-raw-copy');
    fallback.value = copyText;
    fallback.hidden = false;
    element('history-raw').open = true;
    fallback.focus();
    fallback.select();
    status('history-copy-status', 'Use your device’s Copy action on the selected replies.');
  }
});
window.addEventListener('storage', ({ key }) => {
  if (key === sessionTraceKey || key === null) {
    if (!session) {
      restoreSessionTrace();
      renderSessionTrace();
    }
    if (key === sessionTraceKey) return;
  }
  loadHistory();
});
window.addEventListener('pagehide', () => {
  stopMonitor?.();
  if (session) persistSessionTrace();
});
element('delete-reading').addEventListener('click', () => {
  const key = selectedHistoryKey;
  if (!key || !window.confirm('Delete this saved reading?')) return;
  try {
    deleteReading(localStorage, key);
  } catch {
    status('history-status', 'Could not delete this reading from browser storage.', 'error');
    return;
  }
  loadHistory();
});
loadHistory();
restoreSessionTrace();
psaView = mountPsaView({ element, status, renderValues, runOperation, persistReading, downloadFile, reportVehicleReply,
  renderReadTime, onHistoryChanged: loadHistory });

const sectionNav = element('section-nav');
const sectionButtons = [...sectionNav.querySelectorAll('button')];
function showSection(selected) {
  for (const button of sectionButtons) {
    const active = button === selected;
    const panel = element(button.getAttribute('aria-controls'));
    button.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
  }
  psaView.loadCatalog();
}
function navigateSection(id) {
  const button = sectionButtons.find((item) => item.getAttribute('aria-controls') === id);
  showSection(button);
  window.scrollTo(0, 0);
}
for (const button of sectionButtons) {
  button.addEventListener('click', () => {
    showSection(button);
    window.scrollTo(0, 0);
  });
}
showSection(sectionButtons[0]);
sectionNav.hidden = false;

element('serial-settings').hidden = !canConnectSerial;
if (canConnectSerial) {
  connectSerial.classList.toggle('primary', !canConnectBle);
  element('connection-help').textContent = 'For Bluetooth Classic, pair the adapter in your computer’s settings first. For USB, plug it in before choosing its serial port.';
}
if (!canConnectBle && !canConnectSerial) {
  status('connection-status', globalThis.isSecureContext ?
    'Use Safari with beacio enabled for Bluetooth LE on iPhone, or desktop Chrome for serial.' :
    'Adapter connections require HTTPS or a trusted local address.', 'error');
}
showMode();

async function prepareOffline() {
  if (!navigator.serviceWorker) {
    status('offline', 'Offline cache unavailable');
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    if (!registration.active) {
      await waitForWorker(registration.installing || registration.waiting, ['activated']);
    }
    offlineRegistration = registration;
    status('offline', 'App cached');
  } catch {
    status('offline', 'Offline setup failed');
  }
  renderControls();
}

function waitForWorker(worker, states) {
  if (!worker) return Promise.reject(new Error('The app update worker is unavailable.'));
  if (states.includes(worker.state)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', check);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (states.includes(worker.state)) finish();
      else if (worker.state === 'redundant') finish(new Error('The app update could not be installed.'));
    }
    const timeout = setTimeout(() => finish(new Error('The app update took too long.')), 45000);
    worker.addEventListener('statechange', check);
    check();
  });
}

function refreshCachedFiles(worker) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    function finish(error) {
      clearTimeout(timeout);
      port1.close();
      if (error) reject(error);
      else resolve();
    }
    const timeout = setTimeout(() => finish(new Error('Refreshing app files took too long.')), 45000);
    port1.onmessage = ({ data }) => finish(data?.ok ? null : new Error('App files could not be refreshed.'));
    try {
      worker.postMessage('refresh-files', [port2]);
    } catch (error) {
      finish(error);
    }
  });
}

refreshButton.addEventListener('click', async () => {
  if (busy || !offlineRegistration) return;
  const registration = offlineRegistration;
  const previous = registration.active;
  busy = true;
  renderControls();
  status('offline', 'Refreshing app…');
  try {
    await registration.update();
    const worker = registration.installing || registration.waiting;
    if (worker) {
      await waitForWorker(worker, ['installed', 'activating', 'activated']);
      if (worker.state === 'installed') worker.postMessage('activate-update');
      await waitForWorker(worker, ['activated']);
    } else if (registration.active === previous) {
      await refreshCachedFiles(registration.active);
    }
    window.location.reload();
  } catch {
    status('offline', navigator.onLine ? 'Refresh failed · app cached' : 'Offline · app cached');
  } finally {
    busy = false;
    renderControls();
  }
});
prepareOffline();
