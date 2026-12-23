# Technical decisions

## D-001. Use Web Bluetooth on iPhone through Safari with beacio

**Status** · Working setup reported by the user. Adapter-specific checks are pending.

The beacio Safari extension exposes the standard Web Bluetooth API used by AutoDiagHub. The user reported a working setup in Safari with beacio, which is the iPhone setup documented for this project. [beacio documentation](https://beacio.com/docs)

Match the iCar Pro 2S command and response UUIDs on service `18F0` so discovery can select the diagnostic channel when the service exposes additional characteristics. Automatic detection and health reads on the target iCar Pro 2S are pending device verification. [iCar Pro 2S GATT report](https://github.com/dala318/obd2_ble/issues/23)

## D-002. Keep the app and diagnostic processing local

**Status** · Project direction. Offline reopening pending verification.

Serve a static app over HTTPS and test service worker caching in Safari with beacio enabled. Once cached, the app should reopen offline and process vehicle replies locally. [Service worker guide](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)

Give named vehicles a local ID independent of their PSA catalog definition. Tag readings with that ID, and scope scan reuse and dashboard pins to it. Switching named vehicles invalidates live verification. Renaming keeps the same ID so linked data follows the new name. Deleting a profile removes its scan cache and dashboard preset while keeping saved records available in History. Existing readings with no vehicle ID stay unassigned.

## D-003. Validate adapter health and one generic OBD-II read first

**Status** · Proposed first milestone.

Adapter checks and a read-only stored-code request verify the connection from iPhone to vehicle before expanding generic mode coverage and implementing the PSA workflow. Keep response parsing independent of BLE so it can be tested with synthetic data.

Report adapter command acceptance separately from verified multi-frame communication. A firmware banner and a setting acknowledgement describe what the adapter reports. A complete calibration ID reply verifies a multi-frame read on the connected vehicle.

## D-004. Treat Stethos as an optional reference

**Status** · Project direction.

Stethos inspired the project and documents a Bluefy-to-BLE adapter workflow that can be used to check the hardware setup. AutoDiagHub owns its connection and diagnostic flow. [Stethos English documentation](https://github.com/s1v/Stethos/blob/main/README.en.md)

## D-005. Use PSA-RE as the PSA message reference

**Status** · Full PSA-RE vehicle catalog bundled. Live scan routes cover 60 variants across 37 vehicle groups. Hardware validation is pending for the additional profiles.

Use pinned PSA-RE data for vehicle and ECU browsing offline. Enable live scans for profiles with bundled diagnostic routes. Scans use documented identification requests. [Pinned PSA-RE revision](https://github.com/prototux/PSA-RE/tree/67f7581e7622410efdbb29c7eda3b86982b9b450)

Derive live scan coverage from the catalog for variants with a compatible 500 kbit/s CAN architecture, explicit ECU model assignments, and matching diagnostic socket addresses. The picker shows coverage within the variant’s inventory. Newly enabled routes support discovery and documented reads. Profile-specific route overrides and the permission to clear faults remain scoped to the established profiles. [Pinned architecture definitions](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/architectures.yml)

Enable the C4 II B7 profile using its AEE2010.full network membership and the documented socket routes that match its listed ECU models. This provides 28 probeable groups within the shared B7 inventory. Vehicle pinout guidance is based on the architecture pending a B7 vehicle check. [Pinned B7 profile](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/cars/B7.yml)

Extend B7 coverage to 38 groups with vehicle-specific routes, including separate selectors for the rain sensor, seatbelt and door warning display, and power supply protection module. Enable the B0 SID805 diesel ECU on its documented CAN IS pair and keep the vehicle profile available for offline browsing. The new routes enable discovery and supported reads, with physical reachability pending. [Pinned B0 engine definition](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/TOYOTA.full/CMM/HDI_SID805/ecu.yml)

Bundle offline definitions for the six B78 Phase 2 responders with conflicting CAN IDs. The DiagBox report identifies the modules but omits their CAN headers. Keep both documented pairs visible and use a raw trace or a verified vehicle read to resolve the live routes.

Offer a separate B78 Phase 2 route check for the touchscreen `743 → 643`, the shared wiper and rain sensor pair `730 → 710`, the additive pump pairs `731 → 711` and `6C1 → 601`, and VCI `6C8 → 628` with selector `L48`. PSA-RE supplies the model definitions and their primary CAN pairs. The arduino-psa-diag list supplies the alternate pump pair and the VCI transmit selector. Mark a candidate as matched only when its identification reply contains a documented B78 part reference. The 2026-12-04 B78 Phase 2 trace confirms `48` as the receive selector on the tested vehicle. [Pinned PSA-RE](https://github.com/prototux/PSA-RE/tree/67f7581e7622410efdbb29c7eda3b86982b9b450) · [Pinned external ECU list](https://github.com/ludwig-v/arduino-psa-diag/blob/c1409e60798f66bb63149505826170b5eb3c163f/ECU_LIST.md)

The matching live references establish the exact touchscreen and VCI routes for the B78 Phase 2 regular scan. Use both routes for discovery. The touchscreen also supports a read-only fault query.

Use `72` and `71` for the right and left wipers and `70` for the rain sensor on `730 → 710`. Use `41` for the additive pump and `75` for BPGA on `731 → 711`, and `7A` for the hands-free tailgate sensor on `732 → 712`. Corroborate each CAN ID pair and identification request against the pinned PSA-RE model. The regular scan matched all 26 DiagBox responders on the tested B78 Phase 2. BPGA gave no reply in either tool. Retire the optional pass and its replay decoder because the documented `6C1 → 601` alternate pump route added no detections.

The B78 Phase 2 vehicle entry lists EDC17C60, whose only pinned definition lives under AEE2004.ev. Allow this exact cross-architecture reference for B78 Phase 2 because the UDS socket IDs agree and the captured identification reference matches a B78 variant. Require a part-reference match for model-specific parameter and DTC reads. [Pinned EDC17C60 definition](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2004.ev/CMM/EDC17C60/ecu.yml)

Use the exact B78 CIROCCO equipment reference `9813590280` as a model match from the already-recorded `F080` reply. The pinned PSA-RE definition documents the equipment field and the supplied scan agrees with a first-hand B78 installation report. Keep software variant identification based on the pinned catalog. [Pinned CIROCCO F080 definition](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.ev/CMB/CIROCCO/dids/F080.yml) · [B78 owner report](https://www.forum-peugeot.com/Forum/threads/tuto-t%C3%A9l%C3%A9codage-et-calibration-dun-nac-rcc-cirocco-cmb_num-sans-diagbox-via-arduino.121767/page-40)

Default to read-only command batches in the Adapter tab to test CAN routes, session setup, and framing independently of the PSA catalog. A warning and one-run opt-in allow UDS ECU resets, routine control, and clear-all (`14 FF FF FF`). Validate the entire batch before transmission and restore diagnostic settings afterward. Raw clear-all uses the manually entered physical route without looking up an ECU model. A matching pre-clear fault read confirms the responding address, and a follow-up read checks the result. The PSA Diagnostics workflow in D-006 continues to use verified ECU definitions.

Use the BSI's secondary hardware reference, the voltage stabiliser's software edition, and the wipers' steering configuration to distinguish B78 Phase 2 variants that share a primary reference. The BSI field is available in the initial response. The stabiliser and wipers use a follow-up read on the same connection. Keep ambiguity if the supporting value is missing, conflicting, or unrecognised. [BSI F080](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.ev/BSI/BSI2010_EV/dids/F080.yml) · [Stabiliser FE](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.ev/DMTR/DMTR_DTC3B/lids/FE.yml) · [Right wiper D400](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.full/ESV/MOTED_UDS/dids/D400.yml) · [Left wiper D400](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.full/ESV/MOTEV_UDS/dids/D400.yml)

Correlate the documented identification field with the software variant references for the selected vehicle project. An ambiguous or missing match leaves identification unconfirmed. Preserve raw payloads and cite the individual parameter source in live and saved results. For captures with trailing bytes, mark the result partial and decode only fields within the published payload length. [PSA-RE diagnostic format](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/README.md#reading-the-diagnostics)

For candidates of the same model with a shared reference, prefer variants explicitly associated with the selected project over entries without a vehicle assignment. The B78 rain/light sensor route uses one probe for the HELLA and PLUIE_LUMINOSITE options and retains an unconfirmed match when the reference is unknown. Use `19 02 09` for the supported display, rain/light sensor, wiper, and additive pump routes, preserving the selector and restoring adapter settings. The narrow route allowance is for fault reads. [Alternate rain/light sensor definition](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.full/CDPL/RAIN_LIGHT_UDS/ecu.yml)

Offer documented configuration records through a separate read action. A PSA-RE `read-write` access flag makes a record eligible for the read service when its route and session match.

## D-006. Require confirmation for per-ECU DTC clearing

**Status** · Implemented for documented UDS and PSA KWP targets. Hardware verification is pending.

Keep discovery and reads independent of clearing. The clear action names the detected ECU and states the scope of the operation. Confirm the target with a fresh read, send one clear request, and reread its DTCs. Report missing acknowledgement or follow-up data as an uncertain outcome.

Allow a fault-code batch to read an unconfirmed module when the responding candidates share the same verified addressing, protocol, framing, and session behavior. Report codes and status using the protocol decoder. Model-specific descriptions require an identified model because candidate fault tables can differ.

## D-007. Show documented connector pinouts by vehicle

Show the diagnostic CAN pins for the selected vehicle and variant, with a source link. Label architecture-level wiring when there is no exact variant reference. Keep historical pin labels in saved scans and limit their comparisons to matching labels.

Direct B78 PSA scans to CAN-DIAG on pins 3/8. The supplied B78 Phase 2 scan used this pair for all 21 responding diagnostic addresses, including the touchscreen and VCI.

## D-008. Add Web Serial for desktop adapters

Use the shared BLE and serial session to reserve the adapter during passive monitoring. Require silent mode on the connected 11-bit, 500 kbit/s bus. Default to Selected CAN IDs, which captures complete frames from the chosen IDs, including diagnostic traffic. All CAN frames uses a zero acceptance mask. The adapter's shared hardware mask can include extra IDs, so Selected CAN IDs also checks for exact matches in the app. Use compact raw output to reduce transport load. Busy buses can still overflow the adapter buffer. Keep captures in memory and restore normal diagnostic settings before releasing the connection. Reuse the saved ID lists from both former filtered modes in Selected CAN IDs. [ELM327 datasheet](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf#page=76)

Show **Connect via serial** when the browser exposes Web Serial. This supports paired Bluetooth Classic SPP adapters and USB serial ELM327 adapters through the browser’s port picker. Both transports use the same command framing and diagnostic operations, and the trace records the transport and serial baud rate. [Chrome Bluetooth Classic support](https://developer.chrome.com/blog/serial-over-bluetooth/)

## D-009. Open documented PSA KWP sessions before reading

**Status** · Implemented and exercised with synthetic replies. Target-device validation is pending.

The pinned PSA-RE `diag/protocols/KWP-PSA2000.yml` documents cabin session start/end as `10C0` / `1081`, CAN IS start/stop as `81` / `82`, and single-byte `3E` tester present. Bundle a `kwpSession` classification from the ECU’s network membership on that vehicle. Exclusively HS ECUs use IS, and ECUs on cabin or gateway networks use HAB. Expanded coverage stores the classification on the vehicle’s route so shared model definitions can serve different networks.

Every KWP scan probe, parameter batch, DTC read, and confirmed clear opens its session and validates the physically addressed positive reply first. Session start counts as an address response even when identification is unsupported; it does not confirm the model. Close an opened session before changing target or restoring generic OBD settings. Keep-alives run between requests after 900 ms idle, never concurrently with an outstanding reply. Long ECU replies and session timing still need hardware testing.

The catalog remains pinned to `67f7581e7622410efdbb29c7eda3b86982b9b450`. This revision describes the B78 BSM_2010, COM2008P, FMUX, and AAS_UDS models as UDS, so they do not receive KWP handshakes. A different protocol for the actual modules requires exact ECU evidence and revised definitions. The framing comparison in D-010 supersedes the earlier deferral of variable DLC. Manual ISO-TP framing remains deferred.

## D-010. Use variable framing for live scans

**Status** · Implemented with synthetic coverage. The standard scan still needs a vehicle run.

The supplied December 3 B78 Phase 2 / iCar Pro 2S trace adds a confirmed parking-assistance responder at `75D → 65D`: fixed-DLC identification and extended-session opening receive `NO DATA`, while `ATV1`, `1003`, and `22F080` receive positive replies and `1001` closes the session. The automatic scan still detects 10 of 32 entries; this manual AAS read establishes an eleventh responder. The trace supports a framing difference but does not isolate whether extended session is needed under variable DLC. Do not copy the private trace or vehicle identifiers into the repository.

A subsequent complete B78 Phase 2 comparison found 19 responders. Variable framing reached all 19, nine of which required it in that run. Each responding UDS ECU could be reached with variable framing in the default session. Use variable framing for live scan probes to avoid repeating unanswered requests with fixed framing. Try an extended UDS session when default-session identification fails and the pinned model documents service `$10` and sessions `$03` and `$01`. Stop testing sessions after identification and continue checking other ECU candidates. A KWP session reply still counts as a response when identification fails.

Report per-scenario outcomes in the ECU overview, saved report, History, and trace-linked exchange ranges. Retain the first identification-capable profile for later reads on that live connection, preferring it over any session-only KWP profile. Close sessions and restore `ATV0` between scenarios and after reads. Stop if an acknowledged session cannot be restored, and preserve partial scan results. Duplicate captures of the same identity across scenarios must not make identification ambiguous.

Retire the forced UDS session comparison after the regular scan reached all DiagBox responders on the tested B78 Phase 2. Keep the documented extended-session fallback for ECUs that fail default-session identification.

Reuse only the responder list and timestamp from the latest completed scan of a vehicle and variant. Verify the selected ECU with a read-only probe on the current connection before enabling diagnostic reads. This keeps reused lists useful across browser sessions while accounting for different cars that share the same profile. Keep the full scan available to discover changes in equipment or reachability.

Stop remains effective at an ECU boundary. Trace metadata preserves the selected mode. Replay still supports earlier traces that include fixed framing, and the Adapter tab retains manual framing checks.

## Open decisions

| Decision | Information needed |
| --- | --- |
| BLE adapter profile | Exact adapter model and verified GATT service and characteristic UUIDs |
| Offline delivery | Safari cache and offline reopening test with beacio on the target iPhone |
| First PSA-specific read | Exact C4 Picasso variant, relevant PSA-RE entries, and verified adapter access |
