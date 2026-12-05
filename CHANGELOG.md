# Changelog

## Unreleased

### Added

- Added GPC extended-address identification for both wipers, the rain/light sensor, the additive pump, the hands-free tailgate sensor, and BPGA to the regular B78 Phase 2 scan.
- Automatically select the B78 Phase 2 CIROCCO instrument cluster when its documented equipment reference matches the scan reply.
- Automatically select the matched ECU model when a part reference identifies one model with multiple possible software variants, including BSI2010_EV on B78.
- Added automatic Bosch EDC17C60 identification and read-only diagnostics for B78 Phase 2.
- Added the verified touchscreen and VCI identification routes to the regular B78 Phase 2 scan. The optional scan now checks the three remaining candidate routes.
- Displayed the app version in the header and added **Clear saved history** for saved readings, ECU snapshots, and scans.
- Added an opt-in B78 Phase 2 scan pass for additional read-only ECU routes and part-reference matching.
- Added the experimental VCI extended-address route to the B78 Phase 2 scan option and session exports.
- Added **Raw diagnostic commands** in the Adapter tab for read-only UDS and KWP probes, CAN framing checks, and raw replies in the session trace.

- Added offline definitions for six B78 Phase 2 ECUs and displayed both documented CAN address pairs where PSA-RE disagrees.

- Added a **Configuration** panel for reading stored ECU settings, including BECB battery technology and capacity.
- Added offline session replay to view recorded commands and recover readings that were never saved.
- Added read-only OBD-II and PSA tab views for imported or locally recorded sessions.
- Added offline JSON backup and restore for all saved readings, ECU snapshots, and scans.
- Added a bottom section bar on phones and a top section selector on desktop.
- Initial AutoDiagHub documentation covering the proposed architecture, project status, technical decisions, and agent instructions.
- Static diagnostics app with BLE adapter discovery, ELM327 health checks, a read-only generic stored-code scan, and offline caching.
- GitHub Actions workflow to publish the static app to GitHub Pages.
- General OBD-II mode browser with support discovery, live and freeze-frame values, monitor test results, vehicle information, and stored, pending, and permanent trouble codes.
- Local reading history with manual saves, mode filtering, deletion, and trends for comparable live values.
- Offline PSA-RE catalog for the C4 Picasso with read-only ECU scanning, parameter reads, and active or confirmed UDS trouble-code reads.
- Searchable ECU parameters, batch reads, readable UDS fault status flags, and locally saved ECU snapshots.
- **Refresh app** control to update the offline app files while preserving saved readings.
- Remembered PSA vehicle and variant selection and documented per-ECU DTC reads and confirmed clearing for UDS and PSA KWP models.
- Actual ELM327 Health values, including a dedicated firmware version and an on-demand check for the active protocol and vehicle reply.
- Searchable offline picker for the complete pinned PSA-RE vehicle catalog, with live scan coverage labeled by variant.
- On-demand reads of all advertised identifiers in the selected OBD-II mode and raw request and response JSON downloads for new saved readings and PSA ECU snapshots.
- Tappable PSA scan results, progress and stop controls, optional fault-code reads, and offline scan reports with raw exports and comparisons.
- ECU identification reads and expandable explanations of PSA responses in live and saved readings.
- Sticky parameter controls, connection-aware reading timestamps, ECU scan filters and retry, and date-grouped history with raw reply copying.
- Session-wide JSON downloads with timestamped commands, responses, and errors across all diagnostic screens.
- Desktop Web Serial connections for Bluetooth Classic SPP and USB serial ELM327 adapters, with a configurable baud rate.
- ECU software variant matching from vehicle-specific PSA-RE references, including the B78 Phase 2 BECB_GEN2 capture.
- Per-ECU overview, definition links, saved parameter history, and offline KWP/UDS payload decoding with raw hex and decimal output.

### Changed

- Live PSA scans use variable framing for identification. The documented extended-session fallback and optional UDS session comparison remain available. Older fixed-framing traces still replay.

- PSA scans now compare fixed and variable CAN framing for every probe, plus a documented extended UDS session, even after an earlier success. KWP retains its HAB/IS session commands in both framing modes.
- ECU overviews, saved scans, History and trace exports retain per-scenario results. Later ECU reads reuse a successful connection profile, and scans stop with partial results if an acknowledged session cannot be closed. Existing trace replay remains supported.

- Documented Safari with the beacio extension as the reported working iPhone setup and updated the connection prompts.

- Replaced the manual scan pin selector with vehicle-specific diagnostic pinout guidance and removed cross-pin scan comparisons.

- Moved adapter details into the connection card and displayed vehicle replies separately from Bluetooth connection status.
- Parameter reads show documented conversions, preserve extra reply bytes, and label partial, undefined, and invalid results.

- Defined the first milestone as offline-capable, read-only diagnostics for a Citroën C4 Picasso using Bluefy on iPhone and an ELM327-compatible BLE adapter.
- Documented Stethos as the project's starting point and an optional reference.
- Identified PSA-RE as the reference for PSA-specific messages and ECU diagnostic data.
- Defined the three app sections and the requirements for generic mode reporting, PSA ECU discovery, parameter reads, and confirmed per-ECU DTC clearing.

### Fixed

- Corrected B78 connector guidance to use CAN-DIAG on pins 3/8 for PSA scans.
- Show the count and names of detected ECUs when a recorded scan is selected. Older incomplete traces show any completed probes that can be recovered.
- Removed the initial ECU scan progress from replay labels. Replayed scan results show the recorded totals.
- Made **Browse in diagnostic tabs** visible before opening a trace.
- Open documented HAB or IS sessions before PSA KWP scans, identification, parameter reads, DTC reads, and confirmed clears. Recognize positive session replies when identification is unsupported, maintain sessions between requests, and close them afterward.
- Label session replies separately from identification.
- Automatically select the Vgate iCar Pro 2S BLE command and response characteristics when its service exposes extra channels.
