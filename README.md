# AutoDiagHub

AutoDiagHub is a planned offline-first web app for vehicle diagnostics using an iPhone, the Bluefy browser, and an ELM327-compatible OBD-II adapter. The Citroën C4 Picasso is the first vehicle to validate.

## App sections

| Section | What it does |
| --- | --- |
| ELM327 Health | Check whether the adapter responds. Show its reported version, measured supply voltage where available, and the active OBD protocol after a successful vehicle connection. |
| General OBD-II | Show generic diagnostics by hexadecimal service mode. Explain each mode and display the data the vehicle returns, such as live parameters, freeze-frame data, readiness, and trouble codes. |
| PSA Diagnostics | Select a vehicle and variant from the PSA-RE catalog. Scan the expected electronic control units (ECUs) and show which respond. Open a detected ECU to read supported parameters and diagnostic trouble codes (DTCs), or clear its DTCs where the operation is verified. |

## Current implementation

The static app in `dist/` implements ELM327 Health, General OBD-II, and PSA Diagnostics with per-ECU trouble-code reads and confirmed clearing on supported models.

Use **Download session trace** in the connection panel to export the current or most recent adapter session as JSON. It includes all adapter command attempts and replies, errors and any received partial reply, timestamps, and the operations that generated them. This includes health checks, scans and retries, and readings you did not manually save. The browser retains the latest trace for offline download after disconnecting or reopening the app. The trace contains the original adapter text, including any vehicle identifiers returned by a diagnostic request.

In **General OBD-II**, choose a service mode and start a read. For parameterized modes, use **Find supported IDs** to list the identifiers the vehicle reports, enter a known hexadecimal ID, or select **Read all supported** to query each advertised ID once. For freeze-frame data, choose a frame number. Common parameters are decoded with units, and data without a decoder is shown as hexadecimal. Modes `$04` and `$08` provide descriptions only.

Select **Save reading** after a successful read to keep a timestamped copy in this browser's local storage. **Saved readings** groups records by date and lets you filter by mode or ECU. Open a record to view or delete it. For comparable live readings, history shows a trend once two or more samples are saved. A disconnected adapter leaves the last displayed result visible with its original read time. Readings stay in the browser that saved them and are removed if its site data is cleared.

In **Saved readings**, select a new OBD-II reading or PSA ECU snapshot and tap **Download raw exchange** to save a JSON file with the ordered adapter commands, original response text, and any recorded command errors. **View raw exchange** opens the same data in the app. **Copy raw reply** copies the responses to the diagnostic requests, with a selectable text field if direct copying is unavailable. Earlier readings still show their saved results, with raw exchanges available for recordings made after this feature was added.

### PSA Diagnostics

1. Open **PSA Diagnostics** and use **Find a vehicle** to search by make, model, alternate name, or project code. The offline catalog includes 155 variants from all 118 vehicle files in the pinned PSA-RE snapshot. The app restores your selection in the same browser.
2. The **Diagnostic connector** card shows the pinout for the selected variant, with its source and a note if the guidance is only documented for the architecture. Variants marked **Catalog only** show the ECU inventory where PSA-RE provides one. For the four C4 Picasso profiles marked **Scan available**, connect the adapter with the car parked and tap **Scan ECUs**. The progress shows how many ECUs were checked and how many replied. **Stop after current ECU** keeps the completed probes. Select **Include fault codes** before scanning to read faults where a single supported model matches.
3. Filter **ECU scan results** by response and tap a module to open it. Use **Retry this ECU** to check one module again. For a responding ECU, choose its model if several candidates match, then tap **Read fault codes** or open **ECU parameters**. The parameter bar shows the selection count and offers **Clear selection** and **Read selected**. Supported UDS models show active or confirmed DTCs with status flags, and supported PSA KWP models show DTCs with their raw status byte.
4. Tap **Save ECU snapshot** to keep the results with the vehicle, variant, and ECU model. Find them offline under **Saved readings → PSA ECU snapshots**.
5. After a successful DTC read, select **Clear ECU DTCs** if the selected model documents clearing. The confirmation names the ECU and explains which data may be erased. The app sends one clear request and rereads that ECU to report the result.

For B78 with a single-channel adapter, use separate physical passes for CAN IS on pins **6 & 14** (powertrain/chassis, including BVA and DAE) and CAN-DIAG HAB on pins **3 & 8** (BSI gateway and comfort ECUs). Reconnect through the appropriate adapter cable for each pass. The app cannot switch pins, and gateway reachability varies; confirm the wiring for the exact variant. Save each scan separately.

Bundled PSA KWP models now open their documented diagnostic dialogue before scanning or reading: HAB uses `10C0`, IS uses `81`. A positive session reply counts as an ECU response even if `2180` is unsupported; the ECU model remains unconfirmed. The app maintains the session between reads when needed and closes it afterward. The pinned B78 definitions classify BSM_2010, COM2008P (HDC), FMUX, and AAS_UDS as UDS, so this KWP fix does not change their probes. Variable-DLC and manual-framing fallback remain deferred pending adapter verification.

ECU fault freeze-frame reads and hardware verification of per-ECU DTC operations are pending.

When a responding ECU has documented identification fields, tap **Identify ECU** to read the available part numbers, supplier, and software references. The response header shows the CAN route and labels the model as unconfirmed. Expand a reading’s response details to see the request, reassembled payload, and how the app decoded the fields. New ECU snapshots keep these details available offline.

Use **Save scan** to keep the vehicle profile, adapter firmware, scan progress and outcomes, and ordered adapter exchanges. You can save stopped scans and scans where no ECU responds. Open **Saved readings → PSA ECU scans** to download the report or compare it with an earlier scan of the same profile. Fault-code changes are shown where both scans read codes from the same model. Older scans retain any pin label recorded at the time and can be compared with other scans carrying the same label.

The [bundled PSA-RE catalog](dist/psa/NOTICE.txt) is generated with [`scripts/build-psa-catalog.rb`](scripts/build-psa-catalog.rb) from the [pinned PSA-RE revision](https://github.com/prototux/PSA-RE/tree/67f7581e7622410efdbb29c7eda3b86982b9b450). To regenerate it, pass the local PSA-RE checkout and its full revision to the script.

### Connect an adapter

- On **iPhone**, open AutoDiagHub in Bluefy, tap **Connect via Bluetooth LE**, and select an ELM327 adapter that exposes a compatible BLE GATT interface. The Vgate iCar Pro 2S appears as **IOS-Vlink**. Leave **BLE service UUID** blank to use automatic detection. [Bluefy documentation](https://bluefy.app/) · [iCar Pro 2S GATT report](https://github.com/dala318/obd2_ble/issues/23)
- In **desktop Chrome**, pair a Bluetooth Classic SPP adapter in your computer’s Bluetooth settings or plug in a USB serial ELM327 adapter. Tap **Connect via serial** and choose the adapter’s port. The default baud rate is **38400**. If your adapter specifies a different rate, set it under **ELM327 Health and settings** before connecting. [Chrome Bluetooth Classic support](https://developer.chrome.com/blog/serial-over-bluetooth/) · [Chrome Web Serial guide](https://developer.chrome.com/docs/capabilities/serial)

Both connection options work with ELM327 Health, General OBD-II, PSA Diagnostics, and session trace exports. Physical serial adapter testing is pending.

### Run locally

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:8000/` on the same computer. Run `node --test` from the repository root to check the diagnostic flow with simulated replies.

### Publish to GitHub Pages

1. In the repository's Pages settings, set **Build and deployment → Source** to **GitHub Actions**. With **Deploy from a branch** and **/(root)** selected, GitHub publishes the repository root and the app is served at `/autodiaghub/dist/`. [AutoDiagHub Pages settings](https://github.com/pispo1/autodiaghub/settings/pages) · [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. Commit the app in `dist/` and the [deployment workflow](.github/workflows/pages.yml), then push to `main`. The workflow publishes the contents of `dist/` on each push to `main` after Pages is configured.
3. Once the deployment succeeds, open the project URL in Bluefy. [GitHub Actions runs](https://github.com/pispo1/autodiaghub/actions) · [AutoDiagHub on GitHub Pages](https://pispo1.github.io/autodiaghub/)

When updating cached app files, bump the cache version in [`dist/sw.js`](dist/sw.js) so existing installations pick up the new files.

In Bluefy, tap **Refresh app** beside **App cached** while online to download the latest published files and reload. If the download fails, you can keep using the cached version. Saved readings, scans, and ECU snapshots remain available.

### Test on the iPhone

1. Serve the contents of `dist/` from an HTTPS URL reachable by the iPhone and open it in Bluefy. The app is ready for an offline test once it shows **App cached**.
2. With the car parked and the ignition on, connect the adapter. Automatic detection tries BLE service UUIDs `18F0`, `FFF0`, `FFE0`, and Nordic UART. If necessary, enter the adapter's documented service UUID under **ELM327 Health and settings**. The service must expose an identifiable command writer and response notifier.
3. Under **ELM327 Health and settings**, tap **Check generic OBD-II** to see the reported firmware version, identification reply, supply voltage, active protocol and protocol code, and the raw OBD-II PID `$00` reply. Then open **General OBD-II**, select **$03 · Stored trouble codes**, and tap **Read stored codes**.
4. Close the page, disable Wi-Fi and cellular data, leave Bluetooth enabled, and reopen the same URL in Bluefy. Reconnect and repeat the read.

Compatibility with the specific adapter, the C4 Picasso, and offline reopening in Bluefy still needs device testing.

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
