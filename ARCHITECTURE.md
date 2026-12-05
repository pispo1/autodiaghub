# Architecture

AutoDiagHub is a static web app served over HTTPS. It connects to an adapter using Web Bluetooth in Safari with beacio or Web Serial in supported desktop browsers and decodes diagnostic results locally. A service worker caches the app for offline reopening. [Service worker guide](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)

## Proposed data flow

```mermaid
flowchart LR
    A[Offline web app] <-->|Web Bluetooth or Web Serial| B[ELM327-compatible adapter]
    B <-->|OBD-II| C[Citroën C4 Picasso]
```

- A user-initiated connection opens the adapter's BLE GATT service. Use the service and characteristic UUIDs for the exact adapter model, then confirm they work in the target iPhone setup. [Web Bluetooth documentation](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API)
- For the iCar Pro 2S service `18F0`, discovery prefers the reported `2AF1` command writer and `2AF0` response notifier after checking their properties. Other layouts require a single writable characteristic and a single notifying or indicating characteristic on a service. [iCar Pro 2S GATT report](https://github.com/dala318/obd2_ble/issues/23)
- The desktop serial route opens a user-selected paired Bluetooth Classic SPP or wired serial port. BLE and serial share the ELM327 command session, including reply framing, timeouts, and partial-response handling. The serial route cancels and releases the read stream and releases the write lock before closing the port. [Chrome Web Serial guide](https://developer.chrome.com/docs/capabilities/serial)
- The three sections share a single adapter connection. Serialize requests so replies from health checks, generic diagnostics, and PSA diagnostics can be matched to the correct request. Parse replies independently of transport so the diagnostic layer can be tested with synthetic responses.
- The adapter command wrapper captures a session-wide trace with timestamps. Session exports include operation boundaries, available PSA context, and interrupted replies. The browser checkpoints the latest trace after operations and on disconnect or page exit. Per-reading exports keep their own scope.
- Each saveable operation also records its result in the session trace. Replay combines that result with the original exchange range. For older traces, an adapter-shaped reader supplies only matching captured responses to the existing decoders. Replay runs locally without a vehicle connection.
- All runtime assets are packaged with the app. The service worker caches them after the first HTTPS visit. The diagnostic session needs no backend or external requests. Verify offline reopening in Safari with beacio enabled.

## ELM327 Health

Read adapter identification and supply voltage on connection. Extract the reported version from the identification reply and display the reply separately. **Check adapter and vehicle** sends a read-only PID `$00` request and displays the actual reply and active protocol code after successful communication. Missing values are labeled individually. [ELM327 datasheet](https://www.mouser.com/datasheet/2/813/ELM327DS-2489024.pdf)

**Raw diagnostic commands** in the Adapter tab uses the same serialized connection, independently of vehicle and ECU selection. Each batch validates a single CAN route, adapter settings, and read-only UDS or KWP commands before sending anything. It attempts to restore an opened ECU session, restores the generic adapter settings, and records the run in the session trace.

## General OBD-II

The mode selector lists `$01` through `$0A`. Reads are on demand. For parameterized services, discovery follows the support ranges advertised by the vehicle. A known identifier can also be entered manually. The parser handles CAN and legacy reply formats, decodes common values, and displays unknown encodings as hexadecimal. Adapter headers are off, so generic replies can be listed separately without attributing them to an ECU. Successful empty results, explicit unsupported replies, and unconfirmed or invalid replies have distinct messages. [ELM327 datasheet](https://www.mouser.com/datasheet/2/813/ELM327DS-2489024.pdf) · [SAE J1979](https://www.pgmfi.org/files/sae_obdii_j1979_200204.pdf)

Show descriptions for modes that change vehicle state, including `$04` (clear emissions-related diagnostic information) and `$08` (control of an onboard system or test). Opening the section or checking support only sends read requests. The requested clear action is part of the PSA ECU workflow below. [OBD-II service modes](https://www.snapon.com/DiagnosticsManuals/Help/OBDII/Content/Common/Help%20Topics/OBD/OBDII%20Service%20Modes.htm)

**Read all supported** discovers the selected mode's advertised ranges and reads each advertised data identifier sequentially, using the selected frame or sensor where applicable. The result reports each identifier's decoded data or read failure.

An explicit save stores the result, read time, mode, identifier or batch indicator, applicable frame or sensor, and protocol in local storage. The same recording wrapper captures adapter commands and their response text before diagnostic parsing for General OBD-II readings and saved PSA ECU operations. History previews or exports those exchanges as JSON. Each reading has its own versioned key so separate tabs can save independently. The offline history plots single-value Mode `$01` readings with matching PID, protocol, and units. Saved generic readings have no automatic vehicle association.

Bulk history deletion removes the versioned reading keys after confirmation. The session replay trace and vehicle selection use separate storage keys.

## PSA-specific diagnostics

The offline picker includes every vehicle file and variant from the pinned PSA-RE snapshot, with alternate names and project codes. Catalog-only variants include the ECU inventory where documented. Live scan routes are bundled for four C4 Picasso profiles. The generator matches ECU model definitions to each profile's documented diagnostic socket addresses. A sibling architecture record is eligible when the vehicle explicitly lists that model, the record is unique within the architecture family, and its socket addresses match. The service worker caches the catalog and its attribution. [Pinned PSA-RE revision](https://github.com/prototux/PSA-RE/tree/67f7581e7622410efdbb29c7eda3b86982b9b450)

The importer reads vehicle variants and ECU inventories from `cars/`, network inheritance from `architectures.yml`, and node names and socket routes from `nodes/`. It reads per-model addressing, services, sessions, identification ranges, and software variant references from `diag/<architecture>/<node>/<model>/ecu.yml`. It imports read definitions from `lids/` and `dids/` and descriptions from `dtcs.yml`. PSA-RE also documents protocol services under `diag/protocols/`, CAN and other network signals under `buses/`, and its data format and reference tooling under `schemas/` and `dbmuxev/`. The app uses the protocol identifier and approved requests in its transport layer. Definitions and source paths are stored once per model. [PSA-RE repository layout](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/README.md#repository-layout)

PSA KWP models carry a bundled HAB or IS session classification derived from the vehicle network inventory. Each target operation opens the documented session (`10C0` → `50C0` for HAB, `81` → `C1` for IS) before diagnostic reads. The parser validates the route and session echo. An acknowledged start establishes a responder even when its identification read fails; the model stays unconfirmed. Operations close with `1081` or `82` in cleanup. A serialized single-byte `3E` → `7E` exchange refreshes the session between requests after 900 ms idle; there is no background timer racing diagnostic traffic. Generic adapter setup is restored afterward. Live scan probes use variable DLC.

B78 connector guidance directs PSA scans to CAN-DIAG on pins 3/8. The tested Phase 2 scan reached all 21 responding diagnostic addresses over this pair. Connector guidance reflects the selected profile, while the actual wiring depends on the adapter or cable.

For six B78 Phase 2 models that replied in DiagBox, the catalog stores both the model and node-table CAN IDs. The ECU view exposes their definitions for offline decoding. The regular scan uses entries whose CAN IDs pass the live route check.

The B78 Phase 2 regular scan uses the exact model socket addresses for the touchscreen and VCI. The generated definitions mark both as identification-only. Each sends one `F080` probe in the default UDS session with variable CAN framing and requires a B78 part-reference match. The steering-column result retains the COM2008P and VCI identities independently.

The GPC routes attach extended selectors to B78 Phase 2 model links. This scopes the identification-only behavior to the selected variant, including models such as BAAST and BPGA that appear in other profiles. The scanner includes the selector when grouping probes, so each wiper, the rain sensor, the additive pump, and BPGA receive separate identification reads on their shared CAN pairs. The opt-in pass offers the alternate pump address.

The B78 Phase 2 engine scan groups EDC17C60 with the other CMM definitions that share `6A8 → 688` and identification DID `F0FE`. The catalog links the exact EDC17C60 definition from AEE2004.ev, and model-specific reads require a B78 reference match.

The scan UI selects a model when every matching reference points to that definition. It shows the software variant as unresolved when the part reference matches multiple variants of the selected model. Saved trace replay applies the same model selection to the stored matches.

The regular B78 Phase 2 scan can identify CIROCCO from equipment reference `9813590280` in the existing `F080` reply on the instrument cluster socket route. It applies the equipment match only when the model also returned its software identification and the scan has no catalog software-variant match.

The VCI probe uses `6C8 → 628` with CAN extended address `48` on outgoing requests and flow-control frames. The adapter temporarily filters for the same selector on replies. A live B78 Phase 2 capture confirmed `48` on every frame of the VCI reply. The parser checks the selector before reassembling ISO-TP. Adapter settings are restored after the probe. The trace records the route revision so older raw recordings replay both passes in their original order. [ELM327 datasheet](https://www.mouser.com/datasheet/2/813/ELM327DS-2489024.pdf#page=49)

The scanner in `dist/psa.mjs` uses 11-bit CAN at 500 kbit/s. It checks the response address, reassembles ISO-TP frames, verifies the service and identifier in the reply, and deduplicates identical probes. BLE and serial supply the same command session. During offline replay, the decoder follows recorded session exchanges or reads directly from older traces that contain only the read request and reply. [ELM327 datasheet](https://www.mouser.com/datasheet/2/813/ELM327DS-2489024.pdf)

The standard scan tries variable DLC in the default UDS session and can fall back to the documented extended session. KWP uses variable DLC and retains its HAB/IS session pair. A matching identification reply stops testing sessions for that candidate while other ECU candidates are still checked. The optional session comparison runs both eligible UDS sessions with variable DLC. The extended scenario requires service `$10` and sessions `$01` and `$03` in the exact pinned model definition. The scan records the mode so replay can reproduce the attempt order, including fixed-framing scenarios in older traces. Equivalent probes are deduplicated only when their scenario eligibility matches. Each scenario stores its framing, session, route, model candidates, parsed replies, state, rejection/error, and start/end exchange offsets relative to the scan's captured exchange list. The scenario reports when the adapter rejects `ATV1`. The app restores the adapter’s default framing after each attempt. Transport errors or failure to restore an acknowledged session interrupt scanning and retain partial outcomes.

The first successful identification supplies the model's connection profile for later parameter, identification, DTC, and explicitly confirmed clear operations. Identification takes precedence over a session-only KWP match. The UI attaches this profile to a copy of the selected model only while that ECU is verified on the live connection; the catalog is unchanged. Each operation opens the chosen session, serializes supported tester-present commands between reads, returns the ECU to default, and restores `ATV0`. An unsuccessful UDS session start also triggers a best-effort `1001` before leaving the scenario. Repeated identical identification replies across scenarios count as one reference match, while conflicting references remain ambiguous.

Saved scan results and History retain scenario outcomes and connection profiles. Replay recognizes comparison sequences by their recorded framing commands and keeps a separate legacy scan path for earlier captures. New operation snapshots preserve the result without issuing additional requests. Scanning is intentionally slower during this comparison phase; successful variable framing does not yet change the global default.

`dist/psa-decode.mjs` receives reassembled bytes and catalog metadata. Identification requires a unique match between the reference extracted at the documented position and the applicable model variant for the selected project. The decoder uses the documented bit layout, byte order, field types, enum labels, and conversion rules. It stops interpretation of a short fixed-length record. Where the reply exceeds the documented length, it decodes the documented prefix and preserves the remainder as raw bytes. An ambiguous variant layout or unsupported mapped table remains raw. The same decoder accepts offline KWP and UDS capture payloads.

Supported UDS models list active or confirmed DTCs and show the flags reported by the ECU's status-availability mask. Supported PSA KWP models show DTCs with the raw status byte. A confirmed clear first rereads the target ECU, sends a single physically addressed request, and checks the acknowledgement and follow-up DTC list separately. An uncertain result never triggers a retry.

Browser storage retains the selected vehicle and variant and any manually saved snapshots. Disconnecting preserves visible readings and invalidates live ECU verification. A single-ECU retry uses the same read-only scanner for one catalog entry and updates the visible result. A saved scan records its original run. Coverage through the vehicle gateway is pending device validation, as are fault freeze-frame reads.

The ECU view presents **Overview**, **Parameters**, **Raw data**, **Definitions**, and **History**. **Identify ECU** uses the normal documented parameter-read path for equipment and software references. Snapshots retain the original adapter exchanges and the decoding explanation with the exact source revision.

The **Configuration** panel uses the same parameter decoder and snapshot flow for stored settings. The importer accepts records marked `read` or `read-write` when their documented read service matches the ECU protocol. The request path uses KWP `21` or UDS `22`, and filters write-only definitions, write-only variant layouts, and incompatible sessions.

Scans stream one result per checked ECU to the view. Stopping takes effect at an ECU boundary and restores the generic adapter configuration. The optional fault pass reads DTCs during discovery only after a unique supported model matches. Saved reports retain completed outcomes and raw exchanges. History compares scans for the same profile and matches connector labels for older scans. Fault comparisons require a successful read from the same ECU model in both scans. The vehicle picker shows offline pinout guidance from vehicle wiring references where available and architecture references otherwise.

See the [technical decisions](DECISIONS.md) and the [acceptance criteria](PROJECT_STATUS.md).
