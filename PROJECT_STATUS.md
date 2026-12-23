# Project status

**Current phase** · ELM327 Health, General OBD-II, and PSA Diagnostics are implemented. Synthetic tests cover scan outcomes, parameter decoding, and UDS and PSA KWP trouble-code reads and clears. A user reported that AutoDiagHub works on iPhone in Safari with beacio. Offline reopening and specific hardware workflows are tracked below.

## Live additional-route check — 2026-12-04

The B78 Phase 2 comparison trace from the `IOS-Vlink` BLE adapter reporting ELM327 v2.3 checked 32 regular routes and found 19 responders. The opt-in pass matched the touchscreen on `743 → 643` and VCI on `6C8 → 628`. All five VCI reply frames used receive selector `48` and the adapter acknowledged setup and reset. The shared wiper and rain sensor route and both additive pump routes returned `NO DATA`. AAS replied in both the default and extended UDS sessions. Offline replay from raw exchanges reproduced all five additional-route outcomes.

- [x] Generate the verified touchscreen and VCI routes as regular read-only identification probes. Verify that VCI addressing is restored and COM2008P retains its existing fault-read behavior.
- [x] Verify raw scan replay for both historical layouts and the promoted route layout.
- [x] Verify the regular scan, optional results, and trace export in mobile Chrome with simulated BLE.
- [x] Record that all 21 responding diagnostic addresses were reached on CAN-DIAG pins 3/8 and update the B78 connector guidance.
- [ ] Run the updated regular scan on the target B78 Phase 2 vehicle.
- [x] Match the captured CMM identification against the pinned EDC17C60 definition and verify the shared scan probe and read-only fault handling with synthetic responses.
- [x] Verify automatic EDC17C60 selection and fault-code reading in mobile Chrome with simulated BLE.
- [x] Verify that the captured BSI reference resolves to BSI2010_EV in live scan presentation and trace replay even though it matches multiple software variants. Confirmed automatic selection in simulated mobile Chrome.
- [x] Replay the captured instrument cluster replies and verify that the existing scan selects CIROCCO from its equipment reference. Confirmed automatic selection and the unresolved software variant in simulated mobile Chrome.
- [ ] Verify EDC17C60 parameter and DTC reads on the target vehicle.

## B78 extended CAN routing — 2026-12-05

- [x] Validate B78 extended CAN routing for the wipers, rain sensor, additive pump, and tailgate sensor. Include the BPGA route, which gave no reply.
- [x] Verify that the captured DiagBox identification payloads for all five missing ECUs match the pinned model definitions without requiring a unique software variant.
- [x] Simulate the six separate probes, their adapter setup and cleanup, and replay for the current and earlier route layouts.
- [x] Verify separate wiper identities and selector labels in simulated mobile Chrome, and replay the earlier B78 hardware capture from raw exchanges.
- [ ] Confirm the six new routes and their reply selectors in a live B78 Phase 2 scan.

## Framing comparison update — 2026-12-03

The supplied B78 Phase 2 / Vgate iCar Pro 2S trace retains 10 automatic responders and adds AAS through a manual `ATV1` / `1003` / `22F080` sequence, with a successful `1001` closure. Fixed-DLC attempts receive `NO DATA`. This establishes 11 responding ECU addresses across automatic and manual tests, not 11 automatic detections. No private captures or identifying payloads were added to the repository.

- [x] Compare fixed/default and variable/default identification for each live UDS target, including after success.
- [x] Compare variable/extended identification where the exact model documents service `$10` and sessions `$03`/`$01`; record skipped definitions.
- [x] Compare both framing modes for KWP using the model's existing HAB/IS sessions.
- [x] Preserve scenario states, routes, replies, errors and exchange ranges in exports; display results live and in History.
- [x] Reuse an identification-capable connection profile for later reads and confirmed clear operations on the same live connection.
- [x] Verify synthetic early-success continuation, variable-only and extended-only responders, duplicate identity matches, unsupported framing, negative session replies, keep-alives, session cleanup, stop boundaries, partial reports, History retention, and legacy/new replay.
- [x] Review a full B78 Phase 2 comparison with 19 responders. Nine replied only with variable DLC and every UDS responder could be reached in the default session under variable DLC.
- [x] Simulate variable-only probing, UDS extended-session fallback, KWP session-only replies, and replay of current and earlier fixed-framing traces.
- [x] Verify that the opt-in B78 Phase 2 pass checks each candidate route once and distinguishes shared-address replies by part reference.
- [x] Simulate the VCI extended-address probe, including segmented reassembly, selector mismatch, setup rejection, adapter cleanup, and trace replay with and without VCI.
- [x] Verify the VCI result in mobile Chrome and in the downloaded session trace using simulated BLE replies.
- [x] Run **Check additional ECU routes** on the target B78 and review the returned references and session trace.
- [x] Match all 26 DiagBox responders with the regular B78 Phase 2 scan. The alternate pump route added no detections, so remove the optional pass and its history and replay handling.
- [x] Refine B78 Phase 2 variant identification for the BSI, voltage stabiliser, and both wipers. Tests cover matching values, unresolved variants, same-session KWP reads, and separate wiper selectors.
- [x] Count responding modules separately from ECU groups, deduplicate repeated sessions, link each module to its model, and show variant follow-up outcomes separately from detection.
- [x] Retry variant identification for a selected verified module with a documented variant check. Preserve the previous detection and keep other modules in the group intact.
- [ ] Confirm the stabiliser and wiper follow-up requests with AutoDiagHub on the car.
- [x] Remove the forced UDS session comparison option and retain the documented extended-session fallback. Synthetic scans cover default-session success and extended-session fallback.
- [x] Verify extended addressing on the Vgate iCar Pro 2S and check the VCI reply selector on the target B78.
- [ ] Verify the faster default scan on the target vehicle with the same adapter and connection setup.
- [x] Test AAS with variable framing and default-session identification separately from extended-session identification.

Validation: `node --test` passes all six test files. Applicable acceptance cases checked include generic read-only support checks and valid/empty/invalid/disconnected replies, distinct scan outcomes, single-target confirmed clears with a fresh read and follow-up, and restored adapter settings. The automated comparison is verified on the B78 Phase 2 setup above. Offline reopening remains pending on the target device.

## Latest integration evidence — 2026-12-01

User-reported setup: C4 Picasso II B78 Phase 2, AEE2010, Vgate iCar Pro 2S reporting ELM327 v2.3 over BLE, connected through pins 3/8 (11-bit CAN, 500 kbit/s). UDS responders are reported on this setup; KWP scan attempts send `2180` without opening a session and receive `NO DATA`. No raw trace file was supplied in this change. Vehicle year/engine, iOS/Bluefy versions, and offline reopening remain unrecorded or unverified. These reports do not validate the new session implementation.

- [x] Verify session commands against the pinned PSA-RE protocol and bundled vehicle/model entries.
- [x] Add HAB/IS session setup, route-checked acknowledgements, responder detection on session start, serialized keep-alives, and session cleanup before generic adapter restoration.
- [x] Exercise valid and failed handshakes, unsupported identification after session start, deduplicated probes, parameter batches, DTC reads, single confirmed clears and follow-up reads with synthetic data.
- [x] Explain B78 IS/HAB physical scan passes and keep ECU models labeled unconfirmed.
- [ ] Verify new HAB/IS session sequences and keep-alive timing with the target devices, including long replies and session-end acknowledgements.
- [ ] Resolve actual BSM/HDC/FMUX/AAS protocol identity against exact ECU references if missing: the pinned B78 models are UDS, not KWP.
- [x] Implement the fixed/variable framing comparison in D-010; manual ISO-TP framing remains deferred.

Validation for this change: all four synthetic test suites pass (`node --test`), including generic codes/empty/invalid/disconnected replies, read-only generic support checks, scan outcomes and stopping, KWP session setup and cleanup, parameter reads and keep-alives, and one confirmed clear with follow-up reads. All 56 KWP model routes and the scan profiles' network memberships were checked against the pinned upstream YAML. The bundled catalog differs only by added KWP session metadata. The Ruby generator was updated but could not be run in this environment because Ruby is unavailable; its equivalent catalog transformation was checked structurally. Hardware and Bluefy offline acceptance criteria remain pending.

## Remaining work

- [ ] Record the C4 Picasso model year and engine, and the iOS and beacio versions used for testing.
- [ ] Record the adapter model and confirm the GATT service and characteristics used in the working beacio setup.
- [x] Simulate automatic iCar Pro 2S discovery and verify adapter health reads when the service exposes extra BLE characteristics.
- [ ] Confirm iCar Pro 2S automatic detection and adapter health reads on the iPhone in Safari with beacio.
- [ ] After initial setup in Safari with beacio, close the app and reopen it with Wi-Fi and cellular data disabled and Bluetooth still enabled.
- [x] Implement ELM327 Health and the first generic stored-code read. Exercise both with synthetic replies.
- [x] Display the reported firmware number, supply voltage, protocol code, and actual PID `$00` response in the health check.
- [x] Verify adapter capability outcomes and a complete or missing multi-frame calibration ID reply in Chrome with simulated BLE and serial adapters. Confirm normal reads work after each check.
- [x] Verify general adapter details and selected-protocol checks in Chrome with simulated BLE and serial adapters, including a KWP reply, a reported protocol mismatch, and normal reads after restoration.
- [ ] Run a read on the parked C4 Picasso, repeat it offline, and document the setup and testing results in the [README](README.md).
- [x] Add desktop Web Serial and exercise serial diagnostics and cleanup with simulated streams.
- [x] Verify passive diagnostic monitoring with simulated BLE and serial streams, including CAN ID filters, persisted presets, fragmented replies, and normal reads after stopping.
- [x] Verify CSV downloads from a live and stopped passive capture, including replies beyond the visible list and the 10,000-reply stop limit, with simulated BLE and serial streams.
- [x] Verify Selected CAN IDs and All CAN frames in Chrome with simulated BLE and Web Serial adapters. Checked exact ID filtering, reuse of filters from both former filtered modes, persistent filter deletion, fragmented frames, live and stopped CSV, the 200-entry display, the 10,000-entry stop, and normal OBD-II reads afterward. A synthetic stream also verified partial raw capture and settings restoration after `BUFFER FULL`.
- [ ] Verify passive monitoring and stop behavior on the iCar Pro 2S through beacio.
- [ ] Verify connection, unplugging, and reopening with physical Bluetooth Classic and USB serial ELM327 adapters in desktop Chrome.

## General OBD-II and PSA diagnostics

- [x] Expand General OBD-II to show mode descriptions, support status, and returned data by service.
- [x] Save selected General OBD-II readings locally and review them offline, with trends for comparable live readings.
- [x] Back up and restore saved OBD-II readings, PSA snapshots and scans using offline JSON export and import.
- [x] Display the app version in the header and clear all saved readings after confirmation. Verified the version after an offline reload and both canceling and confirming deletion in simulated mobile Chrome.
- [x] Read all advertised identifiers in the selected generic mode and download raw exchanges from newly saved OBD-II readings and PSA ECU snapshots.
- [x] Download the latest adapter session with timestamped exchanges from all diagnostic sections.
- [x] Remove the parking assistance preset from Raw diagnostic commands. The 84 automated tests passed, including raw command handling and PSA scans.
- [x] Replay session files offline and save recovered readings, ECU snapshots, and scans to History.
- [x] Browse recorded OBD-II and PSA operations in their diagnostic tabs, including per-ECU scan outcomes.
- [x] Open responding ECUs directly, stop scans after the current ECU, save or export complete and partial scans, and compare saved scans of the same profile.
- [x] Remember completed PSA scan responder lists by vehicle and variant, verify a reused ECU before live reads, and offer a full rescan.
- [x] Keep scans, dashboard presets, and reading filters separate for named vehicles that share a PSA catalog profile.
- [x] Read all live parameters or all configuration records on a verified ECU. In Chrome with simulated BLE at 320 px and serial at desktop width, verify Scan → ECU, the two independent batches, and field previews with decoded values.
- [x] Rename and delete named vehicles. Verify profile identity on rename, canceling deletion, retaining saved readings in History, and removing only the deleted profile’s cached scan and dashboard preset.
- [x] Pin PSA parameters to a dashboard, read or refresh them live, and save a timestamped sample. Verify vehicle isolation, history filtering, live updates, and offline reopening in Chrome with a simulated adapter.
- [x] Verify one row per decoded dashboard value in both one-time and live reads, and snapshot saving, in mobile and desktop Chrome with simulated adapters.
- [x] Separate the PSA workspace into Vehicle, Scan, ECU, and Dashboard subtabs with tighter spacing. Verify keyboard navigation, sticky tabs, result-to-ECU navigation, and dashboard behavior at 320 px and desktop widths in Chrome.
- [x] Verify remaining previously detected groups on demand in a stoppable batch. Keep verification results separate from the last full-scan responder list.
- [x] Verify the batch skips an individually checked ECU, resumes after stopping, records its scope in the trace, and preserves full-list reuse with simulated BLE and serial adapters.
- [x] Verify unsaved scan reuse after an offline Chrome reload, variant isolation, one-ECU verification, full rescans, and clearing the reusable list with simulated BLE and serial adapters.
- [x] Show diagnostic connector guidance by vehicle or architecture and remove cross-pin comparisons.
- [x] Bundle four C4 Picasso profiles and their matched diagnostic definitions from a pinned PSA-RE revision.
- [x] Enable the C4 II B7 scan and verify 28 probeable groups, synthetic UDS and KWP responders, unprobed inventory entries, and adapter restoration. Chrome with simulated serial verified that the Scan button becomes available on connection and reports both responders.
- [ ] Confirm C4 II B7 connector wiring and live ECU reachability with the target ELM327 adapter.
- [x] Include all 155 variants from the pinned PSA-RE vehicle catalog and label live scan coverage in the offline picker.
- [x] Enable documented scan routes for 59 variants across 36 vehicle groups. Verify all covered groups are checked with synthetic no-reply responses and that the scan restores adapter settings. Chrome with simulated serial checked all 27 covered Berlingo K9 groups, displayed the BSI responder, and displayed both catalog-only explanations.
- [ ] Confirm connector wiring and representative live ECU responses on the newly enabled vehicle profiles.
- [x] Verify the B0 diesel identification dialogue and the separate B7 sensor and display selectors using synthetic replies. Chrome with simulated serial completed the B0 scan and displayed SID805. A full synthetic B7 scan covers 38 ECU groups and restores adapter settings. An older synthetic B7 trace still replays with 28 groups.
- [ ] Verify the B0 diesel route and expanded B7 routes with the target adapters on the corresponding vehicles.
- [x] Implement ECU scanning for documented diagnostic routes, parameter reads, and active or confirmed UDS DTC reads.
- [x] Read fault codes from selected verified modules and save the combined result. Synthetic tests cover mixed UDS and KWP replies, empty lists, individual errors, and a session restoration failure.
- [x] Verify batch module selection, per-module outcomes, saving to History, and trace snapshots in Chrome with simulated BLE and serial adapters.
- [x] Verify one-tap fault-code reads after a scan and after reopening the app. Simulated BLE and serial traces show that remembered responders are verified before fault reads and that no clear command is sent.
- [x] Verify skipped outcomes, unconfirmed-model reads, and expandable per-ECU exchanges in Chrome with simulated BLE and serial adapters. Synthetic tests cover agreement and conflicts between model candidates and escaped raw exchanges in exported reports.
- [x] Verify **Read fault codes during full scans** opens its own results in **ECU fault codes**, with zero codes, a returned code and status flags, and failed or skipped reads in simulated Chrome BLE and serial sessions.
- [x] Verify fault grouping in full scans, single-ECU reads, and batches in simulated mobile Chrome, and verify that the detected list clears counts on disconnect. Synthetic tests cover missing UDS status bits and retaining both groups in HTML and print.
- [x] Verify documented UDS characteristics in both fault groups in simulated Chrome and in exported HTML, including omission of unspecified subtypes.
- [x] Verify the red badge for a nonzero failing count in the live ECU list, fault results, and exported HTML.
- [x] Verify the alternate rain/light sensor reference and fault reads for the five documented B78 Phase 2 modules using synthetic replies. Mobile Chrome checks cover a full scan, separate wiper outcomes, single and batch reads, and no clear commands.
- [ ] Verify fault reads on the five B78 Phase 2 routes using the physical ELM327 adapter.
- [x] Export standalone HTML reports from scan results, fault-code batches, and History, with expandable details and a print layout.
- [x] Verify live and saved HTML downloads, opening the report offline, and printing expandable details in Chrome with simulated BLE.
- [x] Add searchable ECU parameters, batch reads, readable UDS status flags, and locally saved ECU snapshots.
- [x] Display ECU response routes, read documented identification fields, and explain parameter decoding in live and saved results.
- [x] Keep parameter controls accessible while scrolling, mark old readings with timestamps, filter and retry ECU results, and browse saved readings by date or ECU.
- [x] Restore the selected vehicle and variant from browser storage.
- [x] Implement and simulate documented per-ECU DTC reads and confirmed clearing for UDS and PSA KWP.
- [x] Verify B78 Phase 2 BECB identification and parameter decoding against the supplied capture, including unknown identifiers, incomplete replies, and raw trailing data.
- [x] Verify read-only configuration commands using synthetic KWP BECB and UDS BSI replies.
- [ ] Confirm BECB battery technology and capacity from a live `21 B2` read on the target vehicle.
- [x] Verify the ECU overview, parameters, source links, raw capture decoder, and saved history in a desktop browser with simulated BLE and serial.
- [ ] Verify BECB_GEN2 session handling and live identification on a parked B78 Phase 2 with the target ELM327 adapter in Safari with beacio.
- [ ] Validate additional ECU routes and representative captures before extending live scan coverage. Add decoders for mapped and multiplexed parameter layouts once verified samples are available.
- [x] Bundle and display the six B78 Phase 2 definitions with conflicting CAN IDs for offline decoding.
- [x] Add raw read-only command batches to the Adapter tab and verify command validation, session cleanup, and adapter restoration with simulated replies.
- [x] Verify pasted `AT SP 6` aliases and continuation markers, preflight rejection of state-changing requests, and session cleanup with synthetic raw command batches.
- [x] Verify raw reset, routine control, and UDS clear-all opt-in with synthetic replies. Check physical routing, pre-clear validation, a single clear, a follow-up read after a missing acknowledgement, and adapter restoration. Target vehicle and adapter testing is pending.
- [x] Review the supplied parking-assistance trace showing positive variable-DLC session, identification, and closure replies; automated comparison validation is pending.
- [ ] Verify the actual socket CAN IDs for the B78 Phase 2 steering-wheel controls, both front wipers, rain/light sensor, diesel additive pump, and touchscreen.
- [ ] Match the target C4 Picasso to a bundled profile and verify its ECU reachability and read results in Safari with beacio.
- [ ] Verify which UDS ECU models support fault freeze-frame reads and how their records are decoded.
- [ ] Verify per-ECU DTC reads, clear acknowledgements, and follow-up results on the target vehicle.

## Prototype acceptance criteria

- AutoDiagHub connects to the confirmed BLE adapter from Safari with beacio on the iPhone.
- ELM327 Health shows the adapter's reported version and distinguishes adapter responsiveness from successful vehicle communication.
- The app performs a stored-code read on the C4 Picasso and displays the codes or a successful empty result.
- Synthetic tests cover replies with codes, successful empty replies, and invalid replies. A disconnected adapter produces a connection error.
- After the initial HTTPS visit and caching, the app reopens in Safari with beacio and completes a diagnostic read with Wi-Fi and cellular data disabled and Bluetooth enabled.

## Full app acceptance criteria

- General OBD-II shows mode descriptions and returned data, with distinct states for unsupported, empty, and failed or unconfirmed reads. Its support checks leave diagnostic records intact.
- PSA vehicle selection works offline. The scan lists confirmed responders separately from expected ECUs that did not reply or could not be reached.
- A detected ECU with verified definitions supports parameter and DTC reads. For a verified clear operation, cancelling sends no clear request, and confirming sends one to the displayed target and triggers a follow-up read.
