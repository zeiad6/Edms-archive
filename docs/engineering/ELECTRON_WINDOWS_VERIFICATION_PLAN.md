# Electron and Windows desktop verification plan

This page records what the current tree verifies for the Windows desktop application, what exists only as packaging configuration, and what still needs hosted evidence before a release claim. It adds no gate and changes no workflow; it is the companion evidence map for `docs/TESTING.md` and `docs/UPGRADE_COMPATIBILITY.md`, and it resolves audit findings S-04, S-05, S-11, S-14, S-16, S-17, S-18, S-19 and S-21 (`docs/SECURITY_AUDIT.md`) against what the code and workflows actually do.

## How to read the labels

- **CONFIRMED** — a deterministic gate exists at the named path and covers the claim as stated. Confirmed means the check is implemented in the tree; it does not mean a hosted run has passed. Every executed result must be read from its run URL, and the last inspected run (`48520530041`) predates the current fixes, so no hosted result is claimed for this commit.
- **PARTIAL** — a gate exists but stops short of the claim.
- **UNKNOWN** — no gate exists, or no evidence has been collected.

## Current verified state

### 1. Main-process logic on Linux with a mocked Electron — CONFIRMED

`npm run test:electron` runs `node --test electron/*.test.cjs` in the `test` job of `.github/workflows/desktop-windows.yml` (also composed by `ci.yml`). `electron/main.test.cjs` loads the real `electron/main.cjs` in a `vm` context behind a mocked `electron` module, with `app.isPackaged` true by default, so the shipped validators run without an app, server, window, build, or package manager.

| Claim | Evidence in `electron/main.test.cjs` |
|---|---|
| Exact loopback origin only | `isExactLoopbackUrl` accepts `http://127.0.0.1:<port>` only; rejects `localhost`, HTTPS, userinfo, and a wrong port (S-04). |
| IPC authorization fails closed | `isAuthorizedIpcEvent` accepts only the main frame at the exact origin; an empty frame URL and a different sender are rejected (S-04). |
| Health identity is exact | `isExpectedHealthIdentity` accepts exactly `{ ok: true, service: "edms-archive" }` and nothing else (S-04). |
| External navigation allowlist | `isApprovedExternalUrl` allows the approved HTTPS hosts, one donate URL, and one literal mailto; rejects HTTP, lookalike hosts, userinfo tricks, `edms://`, and wrong mailto targets (S-17). |
| Credential store migration | `SecureUsernameStore` keeps the username, drops legacy password ciphertext, deletes `secrets.json`, and propagates a legacy unlink failure (S-05). |
| Restore manifest and staging | Manifest shape is exact; formatVersion 1 applies a staged database and its same-generation WAL to a custom live basename without staging `-shm`; storage and scripts are applied as complete generations; a `configPath` outside staging is rejected in both packaged and development modes before any path operation (S-19). |
| Restore failure paths | An interrupted apply rolls back and verifies the complete old generation; rollback failure preserves every artifact and records `rollback-failed`; a staged symlink is rejected on Linux; a missing staged database fails before any live mutation. |
| Secret persistence | An existing `AUTH_SECRET` keeps its exact bytes and effective value across calls; a cleanup failure preserves the primary error with `cleanupError` (S-18). |
| Log redaction | The effective secret, the inherited secret, session, bearer, userinfo, and loopback-token values are redacted, including across stream chunk boundaries (S-04). |

The staged-symlink case skips on Windows (`t.skip` — "Windows junction/ACL coverage belongs in the Windows runner") and no equivalent fixture exists in the workflow. That path is UNKNOWN.

### 2. Windows candidate packaging pipeline — CONFIRMED

The `release-windows` job of `.github/workflows/desktop-windows.yml` (windows-latest) performs, in order:

- `npm ci --include=optional --ignore-scripts`, then `npm run electron:rebuild` (`electron-rebuild -f -w @libsql/client,sharp`), rebuilding the two native modules against Electron 43's ABI.
- A pinned Tesseract install (`5.5.3.20260724`) from Chocolatey, SHA512-verified before install, with a version assertion on `tesseract.exe --version`.
- `ara`, `eng`, and `osd` traineddata plus the `pdf`, `hocr`, `tsv`, and `txt` configs pinned by git blob SHA-1 from `tessdata_fast` and the `tesseract` repository; every staged file is recorded in the uploaded `ocr-inputs.json`.
- `npm run electron:pack` → `scripts/build-electron.cjs`: standalone staging behind a strict allowlist prune, `scan-wia.ps1` and icon resources, the Tesseract runtime bundle (the build fails loudly when `ara.traineddata` is absent), obfuscation of `electron/main.cjs`, then `electron-builder --win nsis --x64`.
- `scripts/after-pack.cjs`: copies the standalone server past electron-builder's pruning, completes external packages (`@libsql/win32-x64-msvc`, `@img/sharp-win32-x64`, `@neon-rs/load`, `libsql`, and every top-level dependency), prunes non-win32 SWC and native binaries from the staged standalone tree, and refuses to finish when a required runtime file or a bundled OCR model is missing.

Artifact verification confirms the Latin installer name, a size above 10 MB, `latest.yml`, and the presence of `win-unpacked/resources/standalone/server.js`, `.next/BUILD_ID`, and `resources/tesseract/tesseract.exe`. `SHA256SUMS.txt` is generated with LF endings, and the installer, blockmap, update metadata, checksums, provenance, `ocr-inputs.json`, and the smoke/upgrade logs are uploaded as the `edms-windows-candidate` artifact.

### 3. Fresh-build boot smoke on win-unpacked — PARTIAL

The smoke step launches `dist/release/win-unpacked/edms-archive.exe` with an isolated `--user-data-dir` and `--disable-gpu`. It requires `/api/health` to answer `ok` or the loopback 401, and the window milestone `authenticated EDMS page loaded` in `startup.log`; it fails on `render: process gone` or `boot: FAILED` and prints the Windows Application error log for crash diagnosis.

The launch does not pass `--no-sandbox`, so this gate runs with the shipped sandbox setting. `electron/main.cjs` forces `sandbox: true` for packaged builds, and the only `--no-sandbox` run is the explicitly non-representative diagnostic below — this is the evidence S-16 asks for. The step's comments still claim both flags apply to the launch; the argument list carries only `--disable-gpu`.

PARTIAL because the application is started unpacked. No candidate Setup install, installer choice, shortcut, or first-run-from-installer path is exercised.

### 4. Upgrade from v1.0.0 to the candidate — CONFIRMED for the tested matrix

The upgrade step installs the SHA256-pinned published v1.0.0 Setup, runs it once so it creates its database, auth secret, and seeded documents, writes a user file, fingerprints the user-data directory, silently installs the candidate Setup over it, and then requires:

- the user-data fingerprint to be byte-identical after the installer runs;
- the installed executable version to match `package.json`;
- the new version to boot on the old data, judged by `/api/health` and the `authenticated EDMS page loaded` milestone, with a single-instance handover retry;
- the post-boot fingerprint to differ only for `data/edms.db`, `data/app-version.json`, and `scripts/scan-wia.ps1` (app-managed files), with the user's marker file intact.

PARTIAL against the release gate in `docs/UPGRADE_COMPATIBILITY.md`, which also requires a current-stable v1.1.0 and a v1.0.7 real-installer upgrade, exact row manifests with reviewed deltas only, existing login and document access after upgrade, backup and restore restart, and byte-identical `AUTH_SECRET` with reboot comparison. `src/lib/__tests__/upgrade-safety.test.ts` and `migration-safety.test.ts` boot twice on temporary databases, but with synthetic legacy schemas rather than tag-faithful fixtures.

### 5. Real Arabic and English OCR on Windows — PARTIAL

The `Run real Arabic and English scanned-PDF OCR integration` step runs `src/lib/__tests__/pdf-real-engine-windows.test.ts` with `EDMS_RUN_REAL_WINDOWS_OCR=true`. It builds one image-only PDF from a canvas-rendered Arabic and English page, extracts text through the production path (`extractDocumentText` → `runTesseractOcr`), and asserts an Arabic codepoint is present, `EDMS` appears, and the text exceeds 30 characters. It fails rather than skips on the wrong OS or a missing engine.

What it proves: the pinned machine Tesseract engine, the `ara+eng` invocation, pdf.js rasterization, `sharp` preprocessing, and the extraction path work on Windows.

What it does not prove:

- The bundled engine (`resources/tesseract/tesseract.exe` plus `tessdata`) is never executed. The step points `TESSERACT_SRC` at the machine install, and the test runs in plain Node where `process.resourcesPath` does not exist, so `resolveBundledEngine` is skipped. A packaged app resolves the bundled engine first, and that path is only unit-tested with injected seams (`src/lib/__tests__/tesseract.test.ts`).
- The fixture is one synthetic canvas page. `docs/TESTING.md` describes a two-page scanned fixture; the test builds one page, and no page comes from a real JPEG through `src/lib/scan-pdf.ts`.
- Assertions check script presence and one Latin token, not specific Arabic words, shaping, or reading order.

### 6. Provenance, signing record, and release composition — PARTIAL

- The candidate step records `Get-AuthenticodeSignature` status, signer, thumbprint, commit, run URL, artifact bytes, and the Electron and Tesseract versions into `candidate-provenance.json`. It throws only when `EDMS_REQUIRE_AUTHENTICODE=true`, which `release.yml` sets for tag refs.
- `release.yml` preflight requires the tag to match `package.json` and requires `WINDOWS_CSC_LINK`, `WINDOWS_CSC_KEY_PASSWORD`, and `WINDOWS_CERTIFICATE_THUMBPRINT` before a tag publish. The publish job re-verifies `SHA256SUMS.txt`, requires Authenticode status `Valid` and the expected thumbprint, attests build provenance, publishes a prerelease, verifies the published asset digests, and only then marks it latest.
- Signing itself is UNKNOWN (S-11): no signing secret was configured at audit time, every candidate so far is unsigned, and publisher identity has never been demonstrated.

### 7. Diagnostics that deliberately do not gate

The `DIAGNOSTIC A/B` step (`continue-on-error: true`) compares v1.0.0 and the candidate renderer through the remote debugging protocol and prints a verdict. It runs with `--no-sandbox` and `--disable-gpu` and is explicitly non-representative of the shipped configuration. Its output is never a pass or a fail of the release.

## Missing runtime verification

| Area | Gap | Label |
|---|---|---|
| Hosted result for this commit | The last inspected run predates the current fixes; each gate must be re-read from a new run URL. | UNKNOWN |
| Fresh candidate NSIS install | No step installs the candidate Setup on a clean machine and verifies first-run activation, login, and a forced password change. | UNKNOWN |
| Document workflows in the shell | No authenticated login, upload, FTS hit, page view, or download inside the packaged app; `e2e.yml` covers Chromium only (S-14). | UNKNOWN |
| Physical WIA scanner | Hosted runners have no scanner. `scripts/scan-wia.ps1` has never executed against a device, including its exit codes 2 and 3 and its property sets. | UNKNOWN |
| Bundled OCR engine | Only file presence is checked; the packaged Tesseract has never been executed. | UNKNOWN |
| Native modules in the installed app | Nothing opens the bundled libSQL database or runs `sharp` inside the NSIS-installed application (S-21). | UNKNOWN |
| Packaged resource allowlist | The prune walk is a deny-list in the staged standalone tree; no strict win32-x64 allowlist is asserted over the installed tree or the asar. | UNKNOWN |
| Duplicate resources | Nothing asserts that Tesseract, the standalone server, or icons are packaged exactly once (S-21). | UNKNOWN |
| Windows secret-file protection | `persistAuthSecret` notes that mode 0600 is not a Windows ACL guarantee; no per-user ACL/DPAPI step and no cross-user access test exist (S-18). | UNKNOWN |
| Windows junction fixture | The staged-symlink test skips on Windows and no runner equivalent exists. | UNKNOWN |
| Large-PDF performance | No timing or memory measurement exists for many-page OCR or rendering; `performance.yml` benchmarks search only. | UNKNOWN |
| Camera and scanner UI lifecycles | No shell coverage for device enumeration UI, cancellation, or upload lifecycles. | UNKNOWN |

## Required fresh-install and upgrade evidence

Before a stable release claim, the workflow must capture, as sanitized artifacts attached to one run URL:

1. A fresh candidate Setup install on a clean Windows runner: install, first boot, unique administrator activation, forced password change, and a second boot.
2. In the installed application: upload a real PDF and a scanned image, an FTS search hit, a document page view, a download with byte comparison, and Arabic and English rendering.
3. Upgrades from the oldest supported tag (v1.0.0), the current stable (v1.1.0), and v1.0.7, each with a before/after row manifest for every table with reviewed deltas only, a user-file fingerprint, existing login, old-document download, WAL-only rows, and a custom database path.
4. Backup creation before migration and restoration into a clean environment (ZIP, database, and storage) with integrity and foreign-key checks.
5. Interrupted migration and journal recovery at each journal step.
6. A byte-identical `AUTH_SECRET` across the upgrade plus a reboot comparison.

## Native ABI and packaged resource checks

Required before claiming the installed application's native stack (S-21):

1. Inventory the installed tree and the asar, and assert a strict win32-x64 allowlist for every native payload — `@libsql/win32-x64-msvc`, `@img/sharp-win32-x64`, `@next/swc-win32-x64-msvc` — failing on any linux or darwin variant.
2. Execute diagnostics inside the NSIS-installed application, not win-unpacked and not the project tree: open the bundled libSQL database with migrations and `integrity_check`, rasterize one page with `sharp`, and run the bundled `tesseract.exe --version` plus one OCR page.
3. Assert that Tesseract, the standalone server, and the icons each appear exactly once in the package.
4. Retain the asar listing and the installed-tree inventory as artifacts.
5. Keep `npmRebuild: false` and rebuild only through `npm run electron:rebuild`, recording each loaded `.node` against Electron's `process.versions.modules`.

## Arabic and English OCR checks

- Pinned inputs are CONFIRMED: the SHA512-verified Tesseract package, the git-blob-pinned models and configs, and the `ocr-inputs.json` artifact.
- Real-engine execution is PARTIAL as recorded above. To close it: execute the bundled engine from a packaged app; use a three-page fixture (one Arabic, one English, one mixed) at 300 DPI, with at least one page arriving as a real JPEG through `src/lib/scan-pdf.ts`; assert specific Arabic strings and Latin tokens; and keep the machine-install run as a separate, labeled comparison.
- Large-PDF performance is UNKNOWN. Before any performance claim, record wall time and peak RSS for OCR of a defined page count on a Windows runner, with the fixture identity, runner image, and commit recorded.

## WIA hardware-independent fixture expectations

No physical scanner is claimed, and none is required for the gates that can run on hosted runners. What CI can and must host:

1. Parsing fixtures (CONFIRMED, `src/lib/__tests__/wia-devices.test.ts`): `parseWiaDeviceList` line parsing, noise and malformed-line rejection, index ordering, pipe-containing names, `NO_SCANNER` to an empty list, and the option constants (DPI allowlist, WIA color modes 0/1/2, default format).
2. Route-contract fixtures against the documented `scripts/scan-wia.ps1` contract, without hardware: exit 2 becomes an empty device list, exit 3 becomes 503, an out-of-range `device` query value falls back to the default index, and an anonymous caller receives 401. A PowerShell harness that replaces the WIA COM object with a stub would exercise `-ListOnly` output, scan-mode property sets (6146, 6147, 6148), the JPEG transfer, and COM release in `finally`. No such harness exists in the tree (UNKNOWN).
3. The simulation route (`src/app/api/scan/route.ts`) returns a generated sample page marked `simulated: true`; the UI must label that provenance, which the browser E2E consent check covers.

## Summary of labels

| Claim | Label |
|---|---|
| Main-process validators, secure store, restore, secret persistence, redaction | CONFIRMED |
| Windows candidate packaging pipeline and pinned OCR inputs | CONFIRMED |
| v1.0.0 → candidate upgrade on the tested matrix | CONFIRMED |
| Real Arabic/English OCR with the machine engine | PARTIAL |
| Fresh-build boot smoke (win-unpacked, shipped sandbox) | PARTIAL |
| Provenance and signing record | PARTIAL |
| Fresh candidate install, shell document workflows, bundled engine, native diagnostics, resource allowlist, Windows secret ACL, junction fixture, large-PDF performance, physical scanner, Authenticode signing | UNKNOWN |
| Hosted results for this commit | UNKNOWN |

## Claims that must not be made

- Physical WIA scanner support. No scanner has ever been connected; the COM behavior and exit-code routes of `scripts/scan-wia.ps1` are unexecuted.
- Authenticode signing or publisher identity. No signing secret is configured; candidates are unsigned, and the release preflight blocks tags until the secrets and expected thumbprint exist.
- Large-PDF OCR or rendering performance. No measurement exists; search benchmarks in `performance.yml` do not describe the desktop pipeline.