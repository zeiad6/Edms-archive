# Testing

All automated validation runs on GitHub-hosted infrastructure. The owner does not need to install packages or execute tests locally.

## Workflow map

| Workflow | Purpose and retained evidence |
|---|---|
| `ci.yml` | Frozen install without lifecycle scripts, TypeScript, whole-repository ESLint, Vitest, Electron main and CI utility tests, coverage, repository/worker validation, and production build. Artifacts: coverage, repository validation, build logs/manifest. |
| `security.yml` | Production/full-tree audits, secret scanning with SARIF, CodeQL JavaScript/Actions, PR dependency review, CycloneDX SBOM and license policy. Artifacts: audits, SBOM/license report, code-scanning results. |
| `database-compatibility.yml` | Fresh/legacy migration, WAL, rollback/restore, and isolated seed invariants. Artifacts: compatibility and seed logs. |
| `e2e.yml` | Production Chromium fresh activation, login/logout/revocation, document upload/search/preview/download, backup validation, Arabic/English and axe checks. Artifacts: screenshots, traces, videos on failure, HTML/JSON reports. |
| `performance.yml` | Same-database temporary-rebuild versus persistent-FTS benchmark with correctness checks and production bundle measurements. Artifacts: raw samples, bundle sizes/analysis. |
| `desktop-windows.yml` | Native rebuild, pinned OCR packaging, NSIS candidate, SHA-256/provenance, sandboxed boot and upgrade checks. Artifacts: candidate installer, update metadata, checksums, provenance, diagnostics. |
| `release.yml` | Exact-version preflight, CI/security/migration/performance/desktop composition, signing verification, SBOM/provenance, prerelease asset verification, then stable publication. |

New workflows that are not yet present on the default branch cannot be manually dispatched from the GitHub UI. They execute through the draft PR and through `ci.yml` composition. The existing CI entry point also has a modernization-branch-only hosted lockfile regeneration job.

## Baseline and interpretation

Baseline run `48399543811` passed 34 test files/384 tests, TypeScript, and source-scoped ESLint, but failed dependency auditing and skipped the build. Those results are historical, not evidence for the modernized tree.

Current results must be read from the actual PR/job URL. A queued/started job, a skipped job, an installer file's existence, or a non-gating diagnostic is not a pass. Final reporting labels each item **completed**, **tested**, **partially verified**, or **unverified**.

## Unit and integration coverage

Tests exercise real temporary libSQL databases and filesystem fixtures for:

- Unique bootstrap and forced different password, legacy hash preservation, sessions/revocation/expiry/actor identity, last-admin and inactive state.
- Schema migration, verified snapshots, custom database paths, live WAL preservation, corrupt/future DB rejection, and pending restore conflicts.
- Document creation/version validation, real approval actions and concurrency, CSV atomicity, export streams/names, deletion retry, reports, and trash totals.
- Electron exact-origin/IPC/navigation, username-only secure-store migration/deletion, `AUTH_SECRET` persistence, cleanup-error preservation, effective-secret and chunk-boundary startup-log redaction.
- CI report path confinement including symlink targets, PDF canvas bounds/viewer controls, and DPR-independent signature geometry.
- Search request coordination, highlighting, selection reconciliation, locale formatting, and OCR/FTS logic.

The old copied `mayActOnApproval` helper is not accepted as approval coverage. Coverage collection uses a matching V8 provider and uploads LCOV; the initial 30% floor is a baseline, not a target for security-critical modules.

## Browser workflows

`npm run test:e2e` is invoked only by the hosted E2E job after a production build and Chromium installation. It uses one isolated temporary database/server and one worker. Bootstrap secrets remain in the runner's temporary directory and are not attached to reports.

The suite verifies:

- Fresh unique administrator activation, old-secret rejection, forced password change, logout and session replay rejection.
- Real PDF upload, FTS result, document page, full viewer rendering/rotation/fit/focus restoration, print-media visibility, typed signature creation and idempotent retry, download, and ZIP/database/storage backup.
- Arabic RTL/English LTR synchronization, explicit English simulation-provenance consent, real screenshots, and zero critical/serious axe violations.

Additional browser/physical-engine results are required before claiming all routes, camera behavior, PDF rendering, backup/restore restart, or screen-reader support.

## Performance evidence

`benchmark-search.mjs` builds one deterministic database, compares authorized IDs, alternates temporary-rebuild and persistent-FTS variants, performs warmups and at least seven samples, and records raw timings plus peak RSS. It is an algorithm benchmark, not an HTTP latency claim.

`measure-build.mjs` records raw/gzip JS/CSS sizes and largest assets. Future comparisons must use the same workload and record commit, lockfile, runner, Node, and fixture identity. Do not use one best run or a changed dataset as an improvement claim.

## Windows and hardware

Windows checks use the actual packaged application and NSIS installer. They do not prove physical WIA hardware support. Scanner tests use explicit hardware-independent fixtures for enumeration/options/page ordering/cancellation. Real packaged Arabic OCR uses a two-page scanned fixture where implemented; mock execution is not called physical-engine validation.

Stable release also requires publisher signing and expected certificate thumbprint verification. No signing secrets were configured at audit time, so that requirement remains a release blocker until supplied.

## Failure policy

Never weaken TypeScript/security settings, copy a helper instead of the production action, convert a failure to a snapshot, use `npm audit fix --force`, or mark an unrun test as passed. A mandatory failure stops publication, is documented, fixed, and rerun. Secrets, production documents, bootstrap credentials, cookies, and raw secret-scan output must never enter reports or artifacts.
