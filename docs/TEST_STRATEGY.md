# EDMS Archive test strategy

All executable validation belongs on GitHub-hosted runners. Local commands in package scripts are implementation details for those workflows, not a requirement for the owner to build or test a personal machine.

## Baseline evidence

GitHub Actions [run 48399543811](https://github.com/zeiad6/Edms-archive/actions/runs/48399543811) against `c26e1ec` established:

| Check | Result | Evidence limitation |
|---|---|---|
| Frozen dependency installation | Passed on Ubuntu | Does not prove Windows native ABI or runtime loading. |
| TypeScript | Passed | `scripts/` is excluded from `tsconfig.json`. |
| ESLint | Passed for `src/` only | Does not equal `npm run lint` across Electron/scripts/root config. |
| Vitest | 34 files, 384 tests passed in 16 seconds of runner-reported test duration | Unit/integration mixture; no browser or Electron IPC suite. |
| Secret scan | Passed with existing TruffleHog policy | Mutable `latest` image and verified-only policy need review. |
| Production dependency audit | Failed: 10 findings including critical Next.js advisory | Build was skipped; release workflow does not require this job. |
| Production build | Skipped | No clean current-build claim is allowed. |

Existing useful coverage includes real temporary libSQL databases/files, transaction rollback, concurrent document versions, SQLite PRAGMAs, XLSX ZIP validation, and a synthetic migration fixture. That does not establish browser, desktop, historical-upgrade, hardware, or release correctness.

## Test architecture

Use four distinct layers without calling one layer evidence for another:

1. **Static gates:** whole-repository TypeScript/ESLint, formatting/documentation/version checks, lockfile integrity, dependency/license review, action pinning, dead-code checks, and vendored pdf.js worker equality.
2. **Unit and real integration:** pure helpers plus temporary real SQLite/filesystem tests. Test actual actions/routes, not copied business logic. Keep external engines/hardware behind explicit fixtures, but run real Tesseract/Sharp/libSQL in Windows packaging tests.
3. **Browser workflows:** Playwright against a production build on Ubuntu with isolated temporary data, deterministic Arabic/English fixtures, browser-context role isolation, fake camera, controlled latency/failures, screenshots, traces, and axe checks.
4. **Desktop/release:** Windows NSIS packaging, fresh Setup installation, in-place upgrades, real native/OCR operations, restart/shutdown behavior, sandbox configuration, and sanitized diagnostic artifacts. Physical WIA certification is a separate manual hardware lane and is never inferred from mocks.

## Required workflows and ownership

### Pull Request CI

- `npm ci --include=optional` on the documented minimum Node 24.15+ and current Node 24 lane.
- `npm run typecheck`; `npm run lint -- --max-warnings=0`; all Vitest tests; critical real-action integration tests; coverage with matching `@vitest/coverage-v8` and LCOV artifact.
- Production Next build with a build-only non-secret value; upload build manifest and failure logs.
- Documentation version/link/credential checks, changelog consistency, lockfile determinism, and worker/package byte comparison.
- Changed-file-aware additional jobs may optimize runtime, but mandatory full checks must not silently disappear.

### Security pipeline

- Production and full-tree `npm audit` results as separate reviewed gates.
- Secret scanning without mutable images or credential verification callbacks; no secrets in reports.
- CodeQL for JavaScript/TypeScript and Actions where supported, dependency review on PRs, license policy, SBOM, and SARIF upload.
- Security regressions for sessions, RBAC/department isolation, deleted documents, malformed uploads, path traversal, ZIP bombs, tampered sessions, rate limits, XSS/SVG, restore validation, IPC origin, and external navigation.

### Database compatibility pipeline

- Fresh bootstrap, every supported tag-derived schema fixture, current deployed v1.1.0, repeated startup, interrupted migration, rollback, restoration, and custom `DATABASE_URL`.
- Compare complete pre/post records and IDs for users, password hashes, departments, permissions, documents, versions, tags, approvals, notifications, signatures, audit logs, settings, and file checksums. Allow only explicitly reviewed migration deltas.
- Real WAL tests: committed uncheckpointed rows, concurrent writer, busy checkpoint, snapshot/restore, and no live sidecar deletion.
- Failure injection at every migration, snapshot, archive read/write, restore rename, and first restarted boot. Retain sanitized manifests and logs as artifacts.

### Performance pipeline

State the question and acceptance rule before each benchmark. Record commit, dependency lock, OS/runner, Node/Electron/Tesseract versions, fixture checksum, warmups, repetitions, and raw samples. Report median, spread, confidence interval where practical, and peak/steady RSS separately.

Initial same-workload benchmarks:

- Spotlight and advanced search over 10,000 OCR-rich documents with RBAC correctness checks.
- Production route chunks and initial/on-demand JavaScript; browser LCP/INP/CLS on login, dashboard, and documents.
- 500-page and >32 MiB PDF loading, thumbnail visibility, search, close/reopen memory, and network bytes.
- 100-file upload cancellation/object-URL recovery; 2,000-folder and 1,000-selection render profiling.
- Backup/restore duration, peak RSS/disk, archive correctness; cold Electron startup and process memory on Windows.

At least five measured repetitions are required for microbenchmarks, with more for noisy browser/desktop lanes. GitHub runners are not stable enough for universal millisecond SLAs; use runner-class-specific budgets, raw trends, and noise-aware regression thresholds. No optimization claim may use a different dataset or a single best run.

## Critical functional matrices

### Authentication and administration

- Fresh unique bootstrap, one-time credential consumption, forced different password, legacy non-default password preservation, activation expiry.
- Login/logout, session tamper/expiry/replay, password/admin reset revocation, disabled/deleted user, last-admin protection, real-actor impersonation audit.
- Admin/manager/staff direct URL and mutation matrix for every permission; disabled-account edit must not reactivate.

### Documents and approvals

- Upload/magic/SVG/limits, metadata, search/filter/sort/pagination, preview/range/download, version replace/restore, confidentiality/department isolation, trash/restore/purge, deletion retry.
- Real `submitForApproval`, `approveDocument`, and `rejectDocument`: anonymous/inactive/staff/wrong assignee/admin override, double-click/concurrent decision, notification/audit/status transaction. Replace the copied `mayActOnApproval` helper tests.
- Export CSV formula controls, ZIP unique names, large-stream completion, XLSX correctness, audit coverage for every range.

### Scanner and OCR

- Hardware-independent WIA fixtures for enumeration, color/DPI validation, multi-page ordering, cancellation, disconnect, and no-device behavior. Do not claim physical hardware certification.
- Fake dual-camera acquisition, metadata readiness, delayed unmount, facing-mode switch, out-of-order barcode promises, track cleanup.
- Real packaged Arabic/English OCR on text and two-page image-only PDFs; orientation/preprocessing, bounded concurrency, failed page retry, restart lease recovery, and current-version-only FTS.

### Backup and restore

- Successful round-trip first, then malformed ZIP, traversal/symlink chain, entry/expanded-size limits, header-only/truncated/corrupt/FK-invalid/future DB, mismatched WAL, and custom DB path.
- Explicit destructive confirmation, server-side staging token, no second upload, live-state preservation on every failure, journaled restart recovery, and complete storage+DB consistency.

### UI/UX and accessibility

- All major routes in Arabic RTL and English LTR, light/dark/system theme, 360/768/960/1280/1920 widths and 200% zoom.
- axe on every route/state plus keyboard-only and NVDA/VoiceOver checks for menus, grids, dialogs, upload/scanner, forms, and PDF text alternatives. Require zero critical/serious issues and measured 4.5:1 normal-text contrast.
- Explicit loading/error/empty/success states under 401/403/500/invalid JSON/network failure; stale-response and double-submit tests.
- Capture actual cloud screenshots for release documentation. Never fabricate screenshots or use tracked artwork as verification.

## Windows release gate

1. Validate tag/package/lock/notes/README versions and all pinned tool identities.
2. Build and sign according to the release policy; require Setup, blockmap, `latest.yml`, SBOM, provenance, and SHA-256 sums.
3. Fresh-install the actual NSIS Setup, start with production sandbox, authenticate using a runner-only bootstrap secret, perform DB write/read, Sharp transform, PDF text extraction, and real Arabic OCR.
4. Restart and verify secret/data/session policy, health, window, upload/download, and process cleanup.
5. Upgrade from oldest supported and latest published stable installers with real users/documents/password changes/nonempty WAL. Compare semantic records and file hashes; log in and open an old document.
6. Test update metadata from the previous stable build. Verify signature where signing is mandatory and retain sanitized logs/screenshots/checksums.
7. Publish only when every mandatory job has actually succeeded. A started workflow, skipped job, file-presence check, or non-gating diagnostic is not a pass.

## Coverage and honesty rules

Add coverage collection with an initial 30% floor only as a temporary baseline; add higher per-module targets for auth, permissions, restore, migrations, document transactions, and approval decisions. Do not weaken tests, use copied helpers, or convert failures to snapshots to obtain green CI.

Each final result must be labelled **completed**, **tested**, **partially verified**, or **unverified**. Physical scanner support, genuine publisher signing, multi-process deployment, and any unavailable hardware/platform remain explicit limitations rather than implied passes.
