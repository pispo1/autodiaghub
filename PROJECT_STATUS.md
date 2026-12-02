# Project status

**Current phase** · ELM327 Health, General OBD-II, and PSA Diagnostics are implemented. Synthetic tests cover scan outcomes, parameter decoding, and UDS and PSA KWP trouble-code reads and clears. A user reported that AutoDiagHub works on iPhone in Safari with beacio. Offline reopening and specific hardware workflows are tracked below.

## Latest integration evidence — 2026-12-01

User-reported setup: C4 Picasso II B78 Phase 2, AEE2010, Vgate iCar Pro 2S reporting ELM327 v2.3 over BLE, connected through pins 3/8 (11-bit CAN, 500 kbit/s). UDS responders are reported on this setup; KWP scan attempts send `2180` without opening a session and receive `NO DATA`. No raw trace file was supplied in this change. Vehicle year/engine, iOS/Bluefy versions, and offline reopening remain unrecorded or unverified. These reports do not validate the new session implementation.

- [x] Verify session commands against the pinned PSA-RE protocol and bundled vehicle/model entries.
- [x] Add HAB/IS session setup, route-checked acknowledgements, responder detection on session start, serialized keep-alives, and session cleanup before generic adapter restoration.
- [x] Exercise valid and failed handshakes, unsupported identification after session start, deduplicated probes, parameter batches, DTC reads, single confirmed clears and follow-up reads with synthetic data.
- [x] Explain B78 IS/HAB physical scan passes and keep ECU models labeled unconfirmed.
- [ ] Verify new HAB/IS session sequences and keep-alive timing with the target devices, including long replies and session-end acknowledgements.
- [ ] Resolve actual BSM/HDC/FMUX/AAS protocol identity against exact ECU references if missing: the pinned B78 models are UDS, not KWP.
- [ ] Verify an iCar Pro 2S framing fallback if session start still receives `NO DATA`; automatic variable-DLC/manual framing is not implemented.

Validation for this change: all four synthetic test suites pass (`node --test`), including generic codes/empty/invalid/disconnected replies, read-only generic support checks, scan outcomes and stopping, KWP session setup and cleanup, parameter reads and keep-alives, and one confirmed clear with follow-up reads. All 56 KWP model routes and the scan profiles' network memberships were checked against the pinned upstream YAML. The bundled catalog differs only by added KWP session metadata. The Ruby generator was updated but could not be run in this environment because Ruby is unavailable; its equivalent catalog transformation was checked structurally. Hardware and Bluefy offline acceptance criteria remain pending.

## Remaining work

- [ ] Record the C4 Picasso model year and engine, and the iOS and beacio versions used for testing.
- [ ] Record the adapter model and confirm the GATT service and characteristics used in the working beacio setup.
- [x] Simulate automatic iCar Pro 2S discovery and verify adapter health reads when the service exposes extra BLE characteristics.
- [ ] Confirm iCar Pro 2S automatic detection and adapter health reads on the iPhone in Safari with beacio.
- [ ] After initial setup in Safari with beacio, close the app and reopen it with Wi-Fi and cellular data disabled and Bluetooth still enabled.
- [x] Implement ELM327 Health and the first generic stored-code read. Exercise both with synthetic replies.
- [x] Display the reported firmware number, supply voltage, protocol code, and actual PID `$00` response in the health check.
- [ ] Run a read on the parked C4 Picasso, repeat it offline, and document the setup and testing results in the [README](README.md).
- [x] Add desktop Web Serial and exercise serial diagnostics and cleanup with simulated streams.
- [ ] Verify connection, unplugging, and reopening with physical Bluetooth Classic and USB serial ELM327 adapters in desktop Chrome.

## General OBD-II and PSA diagnostics

- [x] Expand General OBD-II to show mode descriptions, support status, and returned data by service.
- [x] Save selected General OBD-II readings locally and review them offline, with trends for comparable live readings.
- [x] Back up and restore saved OBD-II readings, PSA snapshots and scans using offline JSON export and import.
- [x] Read all advertised identifiers in the selected generic mode and download raw exchanges from newly saved OBD-II readings and PSA ECU snapshots.
- [x] Download the latest adapter session with timestamped exchanges from all diagnostic sections.
- [x] Replay session files offline and save recovered readings, ECU snapshots, and scans to History.
- [x] Browse recorded OBD-II and PSA operations in their diagnostic tabs, including per-ECU scan outcomes.
- [x] Open responding ECUs directly, stop scans after the current ECU, save or export complete and partial scans, and compare saved scans of the same profile.
- [x] Show diagnostic connector guidance by vehicle or architecture and remove cross-pin comparisons.
- [x] Bundle four C4 Picasso profiles and their matched diagnostic definitions from a pinned PSA-RE revision.
- [x] Include all 155 variants from the pinned PSA-RE vehicle catalog and label live scan coverage in the offline picker.
- [x] Implement ECU scanning for documented diagnostic routes, parameter reads, and active or confirmed UDS DTC reads.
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
- [ ] Verify the parking assistance session and variable-length CAN frames on the target B78 and adapter.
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
