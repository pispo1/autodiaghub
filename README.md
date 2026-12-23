# AutoDiagHub

AutoDiagHub is an offline-first web app for vehicle diagnostics using an iPhone and an ELM327-compatible OBD-II adapter. On iPhone, the reported working setup uses Safari with the beacio extension. The Citroën C4 Picasso is the first vehicle to validate.

## App sections

Use the bottom bar on phones or the top selector on desktop to switch between **Adapter**, **OBD-II**, **PSA**, and **History**.
The app version appears next to **AutoDiagHub** in the header.

In **PSA → Vehicle → My vehicles**, select the correct catalog vehicle and variant, then **Save as new vehicle** with a name. Select that saved vehicle before scanning or reading. Each named vehicle has its own reusable scan, dashboard preset, and readings. To edit a saved profile, select it, enter a new name, and tap **Rename vehicle**. **Delete vehicle** removes the profile, its dashboard preset, and its automatically cached scan after confirmation. History keeps saved readings and scans. Use **Filter by saved vehicle** in History. History backups carry the vehicle labels on readings, while the saved vehicle list and dashboard presets stay in this browser.

| Section | What it does |
| --- | --- |
| ELM327 Health | Check whether the adapter responds. Show its reported version, measured supply voltage where available, and the active OBD protocol after a successful vehicle connection. |
| General OBD-II | Show generic diagnostics by hexadecimal service mode. Explain each mode and display the data the vehicle returns, such as live parameters, freeze-frame data, readiness, and trouble codes. |
| PSA Diagnostics | Select a vehicle and variant from the PSA-RE catalog. Scan the expected electronic control units (ECUs) and show which respond. Open a detected ECU to read supported parameters and diagnostic trouble codes (DTCs), or clear its DTCs where the operation is verified. |

## Current implementation

The static app in `dist/` implements ELM327 Health, General OBD-II, and PSA Diagnostics with per-ECU trouble-code reads and confirmed clearing on supported models.

Use **Download session trace** in the connection panel to export the current or most recent adapter session as JSON. It includes all adapter command attempts and replies, errors and any received partial reply, timestamps, and the operations that generated them. This includes health checks, scans and retries, and readings you did not manually save. The browser retains the latest trace for offline download after disconnecting or reopening the app. The trace contains the original adapter text, including any vehicle identifiers returned by a diagnostic request.

Open **Adapter → Passive CAN monitor** to listen on the connected 11-bit, 500 kbit/s bus. Choose **Selected CAN IDs** and enter up to 16 hexadecimal IDs from `000` through `7FF`, such as `072, 0A8`. Tap **Save filter** to reuse those IDs in this browser. Choose **All CAN frames** to capture traffic without an ID filter. Both modes retain full frame data, including diagnostic traffic, and remote frames reported as `RTR`.

Tap **Start monitoring**, then **Stop** to return the adapter to regular diagnostics. **Download capture** exports the current capture as CSV with browser UTC timestamps, CAN IDs, and hexadecimal data. The display shows the latest 200 entries. The capture stops at 10,000 entries and stays available until a new capture starts or the page closes. On a busy bus, the adapter can report `BUFFER FULL` and end the capture early. Received entries remain available for download. Physical adapter streaming is pending verification. [ELM327 datasheet](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf#page=76)

To recover a result you forgot to save, choose **Replay session** from **Adapter** or open **History → Replay session trace**. Open the latest local session or a previously downloaded trace file, select an operation, and choose **Save to history** when a result is available. Replay works offline and uses only the recorded replies. Older traces can recover supported OBD-II and PSA results when their recorded commands match the decoder. Other operations remain available as raw exchanges.

Choose **Browse in diagnostic tabs** under **History → Replay session trace** to review recorded operations in **OBD-II** and **PSA**. It uses the open trace or the latest local session, and opens a file picker when neither is available. Selecting an ECU scan shows the detected count and ECU names. In PSA, choose **All scanned ECUs** to see every outcome or select an individual ECU. Use **Back to trace** for the session timeline, or **Return to live diagnostics** to leave the recorded view.

In **General OBD-II**, choose a service mode and start a read. For parameterized modes, use **Find supported IDs** to list the identifiers the vehicle reports, enter a known hexadecimal ID, or select **Read all supported** to query each advertised ID once. For freeze-frame data, choose a frame number. Common parameters are decoded with units, and data without a decoder is shown as hexadecimal. Modes `$04` and `$08` provide descriptions only.

Select **Save reading** after a successful read to keep a timestamped copy in this browser's local storage. **Saved readings** groups records by date and lets you filter by mode or ECU. Open a record to view or delete it. For comparable live readings, history shows a trend once two or more samples are saved. A disconnected adapter leaves the last displayed result visible with its original read time. Readings stay in the browser that saved them and are removed if its site data is cleared.

In **History**, select **Export history** to download a JSON backup of all saved OBD-II readings, PSA ECU snapshots, scans, and fault-code batches, including any raw exchanges they contain. Use **Import history** to open that backup on the same device or in another browser. Import keeps existing history and skips entries already saved. Select **Clear saved history** and confirm to delete those records from this browser. All three actions work offline.

In **Saved readings**, select a new OBD-II reading or PSA ECU snapshot and tap **Download raw exchange** to save a JSON file with the ordered adapter commands, original response text, and any recorded command errors. **View raw exchange** opens the same data in the app. **Copy raw reply** copies the responses to the diagnostic requests, with a selectable text field if direct copying is unavailable. Earlier readings still show their saved results, with raw exchanges available for recordings made after this feature was added.

### PSA Diagnostics

Use the **Vehicle** subtab for saved profiles and connector guidance, **Scan** for discovery and batch fault codes, **ECU** for the selected module, and **Dashboard** for pinned live data. Opening a scan result switches to its ECU. Adding parameters switches to the Dashboard. Live updates stop when you leave the Dashboard.

1. Open **PSA Diagnostics** and use **Find a vehicle** to search by make, model, alternate name, or project code. The offline catalog includes 155 variants from all 118 vehicle files in the pinned PSA-RE snapshot. The app restores your selection in the same browser.
2. The **Diagnostic connector** card shows the pinout for the selected variant, with its source and a note if the guidance is only documented for the architecture. **Scan available** shows how many ECU groups have scannable routes. **Catalog only** keeps the documented inventory visible, and the **Scan** tab explains why scanning is unavailable. For eligible profiles, connect the adapter with the car parked and tap **Scan ECUs**. The progress shows how many ECUs were checked and how many replied. **Stop after current ECU** keeps the completed probes. Select **Read fault codes during full scans** to read faults where a single supported model matches. **ECU fault codes → Read during scan** opens with the results, including zero codes, failed reads, and skipped responders.
3. Filter **ECU scan results** by response and tap a module to open it. Use **Retry this ECU** to check one module again. **Overview** shows the CAN route, protocol, and identification confidence. A unique part-reference match for the selected vehicle identifies the ECU model and software variant. When several profiles remain possible, choose one before opening **Parameters** or using **Read fault codes**. Supported UDS models show active or confirmed DTCs with status flags, and supported PSA KWP models show DTCs with their raw status byte.
4. Tap **Save ECU snapshot** to keep the results with the vehicle, variant, and ECU model. Find them offline under **Saved readings → PSA ECU snapshots**.
5. After a successful DTC read, select **Clear ECU DTCs** where the selected vehicle profile and ECU support clearing. The confirmation names the ECU and explains which data may be erased. The app sends one clear request and rereads that ECU to report the result.

Live scans cover 60 of the 155 bundled variants across 37 vehicle groups. The scanner uses documented 11-bit CAN routes at 500 kbit/s. C1, 107, and Aygo models in the B0 profile currently have coverage for one ECU group, the SID805 diesel engine. The C4 II B7 profile covers 38 groups. Physical adapter and vehicle testing is pending for the additional routes.

For B78 PSA scans, use CAN-DIAG on vehicle pins **3** (CAN High) and **8** (CAN Low). The tested B78 Phase 2 scan reached all 21 responding diagnostic addresses on that pair.

Bundled PSA KWP models now open their documented diagnostic dialogue before scanning or reading: HAB uses `10C0`, IS uses `81`. A positive session reply counts as an ECU response even if `2180` is unsupported; the ECU model remains unconfirmed. The app maintains the session between reads when needed and closes it afterward. The pinned B78 definitions classify BSM_2010, COM2008P (HDC), FMUX, and AAS_UDS as UDS, so this KWP fix does not change their probes. Live PSA scans use variable DLC (`ATV1`) for every identification probe. UDS can try extended session `1003` after a failed identification when the pinned definition documents it. KWP uses its documented HAB or IS dialogue.

ECU fault freeze-frame reads and hardware verification of per-ECU DTC operations are pending.

The **Detected** ECU list shows fault counts after a successful read on the current connection. Counts reset when you disconnect or switch vehicles. For UDS replies with a supported **Test failed** flag, the app shows failing codes first and keeps other confirmed codes in an expandable section. Scan and batch HTML reports keep both groups, including when printed. ECUs with other status formats show the total returned and their available status values.

UDS faults with a recognized failure-type suffix show a separate **Characteristic** in the app and HTML reports. For example, `-11` indicates a short to ground, `-55` indicates an unconfigured feature, and `-62` indicates a signal comparison fault. The characteristic supplements the ECU description and status flags. [SAE J2012](https://saemobilus.sae.org/standards/j2012_201303-diagnostic-trouble-code-definitions) · [Failure-type examples](https://static.nhtsa.gov/odi/tsbs/2025/MC-11018429-0001.pdf#page=3) · [Signal comparison example](https://static.nhtsa.gov/odi/inv/2012/INRD-PE12017-56148P.pdf#page=3)

Tap **Identify ECU** to read the references documented for the selected model. Expand a parameter’s result for raw hexadecimal and decimal values, field interpretations, and a link to the exact PSA-RE definition. **Raw data** shows the last operation’s adapter exchanges and decodes pasted KWP `21` or UDS `22` payloads offline under the selected definition. **Definitions** lists the pinned sources, services, sessions, and data identifiers. **History** shows saved parameter readings for the same vehicle profile and ECU model.

In an ECU’s **Parameters** panel, tap **Read all parameters** to request every available parameter, or select records and tap **Read parameters**. Expand **Values** on a record to see the documented fields and units before reading and the latest returned values afterward. Select parameters and tap **Add to dashboard** to pin them. The **Live data dashboard** combines pins from different ECUs and remembers them for the selected vehicle. Verify the pinned ECUs, then tap **Read dashboard** for a single pass or **Start live updates** to refresh at three-second intervals after each pass. Save the latest sample with **Save dashboard reading**.

In **Scan** or **Dashboard**, tap **Read fault codes** to check all previously detected modules with supported fault-code reads. If you have reconnected or reopened the app, it verifies the relevant responders from the previous scan before reading them. To check a subset, open **ECU fault codes** in **Scan**, choose verified modules, and tap **Read selected fault codes**. The report lists results and reasons for skipped ECUs. **Model unconfirmed** means the app used the diagnostic route, session, and read service shared by the remaining candidates and displays codes and status without model-specific descriptions. Expand **Raw exchanges** for each attempted read. If the connection or session restoration fails, the remaining eligible modules show **Not attempted**. **Save fault-code batch** saves the results and exchanges under **Saved readings → PSA fault-code batches**.

On B78 Phase 2, the multifunction display, rain/light sensor, additive pump, and both wipers support the documented UDS fault read in single-ECU reads, fault batches, and full scans with fault reading enabled. The app preserves the selector through the request and response for extended routes. The rain/light sensor probe can identify either HELLA or PLUIE_LUMINOSITE from the returned reference. These routes need physical adapter verification for fault reads.

Open **Configuration** on a detected ECU to read its stored settings. Tap **Read all configuration** or select records and tap **Read configuration**. Expand **Values** to see what each record contains. Both **Read all** actions cover their full list even when the search field filters what you see. Configuration reads use the documented read service, including for records PSA-RE marks as readable and writable. For BECB_GEN2, record `$B2` includes the configured battery technology and capacity. [BECB_GEN2 configuration definition](https://github.com/prototux/PSA-RE/blob/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.ev/BECB/BECB_GEN2/lids/B2.yml)

For **C4 SpaceTourer → Phase 2 → BECB**, the reference capture’s `21 D7` response matches software variant `B78_V4` through reference `9814653780`. PSA-RE describes `21 D0` as the equipment part number and `21 D8` as the software edition. On the captured `21 C1` reply, the documented fields give **15 °C** and **67%**. The `21 C2` fields give **0.02 A** and **4 Ah**. These results are marked partial because the replies contain more bytes than the published layouts describe. [BECB_GEN2 definitions](https://github.com/prototux/PSA-RE/tree/67f7581e7622410efdbb29c7eda3b86982b9b450/diag/AEE2010.ev/BECB/BECB_GEN2)

Each ECU’s **Overview** lists the scenarios run and the connection selected for later reads. **Stop after current ECU** finishes the current ECU. The first successful identification profile is reused for parameters, identification, and fault operations on the same connection; an identification reply takes precedence over a KWP session-only reply. Disconnecting invalidates that live selection. Each scenario closes any opened session and restores fixed framing; a failed acknowledged-session closure stops the scan.

Saved scans and session exports preserve the scan mode and each scenario’s outcome, route, request, replies, and exchange range. Current and older scan modes can be replayed offline. In one B78 Phase 2 comparison, variable framing reached all 19 responders, nine of which gave no matching reply with fixed framing. Every UDS responder in that run replied in the default session under variable framing.

On **B78 Phase 2**, the regular scan uses extended CAN addressing for both wipers, the rain/light sensor, the additive pump, the hands-free tailgate sensor, and BPGA. It reads identification and requires a matching B78 part reference. Results list the two wipers and the two steering-wheel modules separately when both respond. The tested scan reached all 26 modules that replied in the DiagBox report, across 24 ECU groups. BPGA gave no reply in either scan.

For B78 Phase 2 variant identification, the scan uses the BSI's secondary hardware reference from its existing `22 F0 80` reply. If multiple variants still match the initial identification for the voltage stabiliser or either wiper, the scan reads `21 FE` for the stabiliser's edition or `22 D4 00` for the wiper's steering configuration. These reads use the same ECU route and session as identification. Results show the matched model and the variant separately. **Overview** shows which follow-up request failed when the variant remains unresolved.

Open a verified module marked **Variant unresolved** and select **Retry identification** when a documented variant check is available. The app verifies the selected module's primary reference and retries its variant check. If it still cannot identify the variant, the module stays detected.

Use **Save scan** to keep the vehicle profile, adapter firmware, scan progress and outcomes, and ordered adapter exchanges. You can save stopped scans and scans where no ECU responds. Open **Saved readings → PSA ECU scans** to download the report or compare it with an earlier scan of the same profile. Fault-code changes are shown where both scans read codes from the same model. Older scans retain any pin label recorded at the time and can be compared with other scans carrying the same label.

Select **Download HTML report** after a PSA scan or fault-code batch, or open a saved result in **History**. The report opens offline and shows module routes, models, variants, and available fault-code results. Expand **Details** for individual codes or identification follow-ups. Print the report from your browser to save a PDF. Use the JSON session trace for raw exchanges and replay.

**Reuse last scan** loads the responder list for the selected vehicle and variant, even if you skipped **Save scan**. The list is labelled **Last seen** with the scan date. With an adapter connected, opening an ECU runs a fresh check for that ECU before enabling supported live reads. **Retry unverified ECUs** checks the remaining previously detected ECU groups without repeating checks already made on this connection. Use **Stop after current ECU** to pause and retry the remaining groups later. **Force full rescan** checks the entire profile again, including earlier nonresponders. Use it when switching to another car with the same profile. **Clear saved history** also clears the reusable lists.

The [bundled PSA-RE catalog](dist/psa/NOTICE.txt) is generated from a local checkout or a pinned source archive. To update it, run `ruby scripts/build-psa-catalog.rb /path/to/PSA-RE FULL_COMMIT_SHA`, review the route and definition changes, run `node --test`, and update the service worker cache version and attribution if the revision changes. [Pinned PSA-RE revision](https://github.com/prototux/PSA-RE/tree/67f7581e7622410efdbb29c7eda3b86982b9b450)

### Connect an adapter

- On **iPhone**, enable the beacio extension in Safari and open AutoDiagHub over HTTPS. Tap **Connect via Bluetooth LE** and select your BLE adapter. The Vgate iCar Pro 2S appears as **IOS-Vlink**. Leave **BLE service UUID** blank to use automatic detection. [beacio setup](https://beacio.com/setup) · [iCar Pro 2S GATT report](https://github.com/dala318/obd2_ble/issues/23)
- In **desktop Chrome**, pair a Bluetooth Classic SPP adapter in your computer’s Bluetooth settings or plug in a USB serial ELM327 adapter. Tap **Connect via serial** and choose the adapter’s port. The default baud rate is **38400**. If your adapter specifies a different rate, set it under **ELM327 Health and settings** before connecting. [Chrome Bluetooth Classic support](https://developer.chrome.com/blog/serial-over-bluetooth/) · [Chrome Web Serial guide](https://developer.chrome.com/docs/capabilities/serial)

Both connection options work with ELM327 Health, General OBD-II, PSA Diagnostics, and session trace exports. Physical serial adapter testing is pending.

Under **ELM327 Health and settings**, use **Test adapter capabilities** to check whether the adapter accepts the CAN setup commands used for PSA diagnostics. The test displays each command and reply. **Verify multi-frame reply** separately requests the vehicle's OBD-II calibration ID and checks whether a complete multi-frame CAN reply arrived. An inconclusive result can mean that the vehicle did not supply a calibration ID. Both tests restore the app's normal adapter settings. [DDT4All command reference](https://github.com/cedricp/ddt4all/blob/6b6c4902049949e45a629e0118ebc2cb0b400c30/src/ddt4all/core/elm/constants.py#L57)

Open **General adapter diagnostics** for the adapter description, stored device identifier, ignition-sense input, CAN error counters, signal frequency when reported, and programmable-parameter summary. **Test selected protocol** uses one standard OBD-II protocol for a read-only PID `$00` request, verifies the reported protocol, and restores normal settings. [Elm Electronics command reference](https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf#page=10)

Open **Adapter → Raw diagnostic commands** to test a CAN route or diagnostic session. Paste one command per line for one ECU and select **Run commands**. The panel maps `AT SP 6` to `AT TP 6` and validates the whole batch before sending it. The panel shows raw replies, including `NO DATA`. Use **Download session trace** to export the run.

For UDS resets, routine control, or `14 FF FF FF` fault clearing, review the warning and select **Allow ECU changes for this run**. The checkbox clears on submission. For a raw clear, the app uses the manually entered physical CAN route and requires a valid `19 02 FF` fault read from the matching ECU before it sends the clear. It attempts another fault read after sending the clear and reports missing acknowledgements or follow-up replies. If the ECU has just reset and gives no valid pre-clear reply, the clear is skipped.

### Run locally

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:8000/` on the same computer. Run `node --test` from the repository root to check the diagnostic flow with simulated replies.

### Publish to GitHub Pages

1. In the repository's Pages settings, set **Build and deployment → Source** to **GitHub Actions**. With **Deploy from a branch** and **/(root)** selected, GitHub publishes the repository root and the app is served at `/autodiaghub/dist/`. [AutoDiagHub Pages settings](https://github.com/pispo1/autodiaghub/settings/pages) · [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. Commit the app in `dist/` and the [deployment workflow](.github/workflows/pages.yml), then push to `main`. The workflow publishes the contents of `dist/` on each push to `main` after Pages is configured.
3. Once the deployment succeeds, open the project URL in Safari with beacio enabled. [GitHub Actions runs](https://github.com/pispo1/autodiaghub/actions) · [AutoDiagHub on GitHub Pages](https://pispo1.github.io/autodiaghub/)

When updating cached app files, bump the cache version in [`dist/sw.js`](dist/sw.js) so existing installations pick up the new files.

Tap **Refresh app** beside **App cached** while online to download the latest published files and reload. If the download fails, you can keep using the cached version. Saved readings, scans, and ECU snapshots remain available.

### Test on the iPhone

1. Serve the contents of `dist/` from an HTTPS URL reachable by the iPhone and open it in Safari with beacio enabled. The app is ready for an offline test once it shows **App cached**.
2. With the car parked and the ignition on, connect the adapter. Automatic detection tries BLE service UUIDs `18F0`, `FFF0`, `FFE0`, and Nordic UART. If necessary, enter the adapter's documented service UUID under **ELM327 Health and settings**. The service must expose an identifiable command writer and response notifier.
3. Under **ELM327 Health and settings**, tap **Check generic OBD-II** to see the reported firmware version, identification reply, supply voltage, active protocol and protocol code, and the raw OBD-II PID `$00` reply. Then open **General OBD-II**, select **$03 · Stored trouble codes**, and tap **Read stored codes**.
4. Close the page, disable Wi-Fi and cellular data, leave Bluetooth enabled, and reopen the same URL in Safari. Reconnect and repeat the read.

A user reported that AutoDiagHub works in Safari with beacio. Offline reopening and the B78 BECB live diagnostic flow remain to be verified on that setup.

## Project references

Stethos was the starting point for AutoDiagHub. It documents the same connection path through Bluefy and a BLE OBD-II adapter, and can serve as an optional compatibility check with the C4 Picasso. [Stethos app](https://s1v.github.io/Stethos/) · [English documentation](https://github.com/s1v/Stethos/blob/main/README.en.md)

PSA-RE provides the vehicle and ECU definitions for PSA Diagnostics. It also documents in-car messages and signals. [PSA-RE repository](https://github.com/prototux/PSA-RE)

## Documentation

| Document | Contents |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Proposed architecture and data flow |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Status, remaining tasks, and acceptance criteria |
| [DECISIONS.md](DECISIONS.md) | Technical decisions, rationale, and open questions |
| [AGENTS.md](AGENTS.md) | Instructions for agents working in the repository |
| [CHANGELOG.md](CHANGELOG.md) | Change history |
