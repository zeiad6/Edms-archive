# EDMS Archive improvement roadmap

Skills: `engineering-skill-orchestration` (task decomposition and independent acceptance), `multi-agent-orchestration` (disjoint ownership and integration), `security-audit-engineering` (threat model and reproducible findings), `performance-benchmarking` (same-workload measured changes). UI implementation will additionally use the available frontend review guidance; no external skill is claimed as installed.

The priority order is data integrity and authentication, authorization and document lifecycle, Electron trust and native correctness, cloud release evidence, measured performance, then UI refinement. Cosmetic work must not hide or outrank a critical regression.

## Execution DAG and ownership

| Task | Depends on | Owned scope | Acceptance evidence |
|---|---|---|---|
| T0 Discovery | None | Whole repository/read-only history and baseline CI | The six phase-zero documents exist; findings cite code and cloud evidence. |
| T1 Identity and user lifecycle | T0 | Password/bootstrap, sessions, auth/users actions, login/user UI, related schema/tests | Unique bootstrap; revocable sessions; last-admin and disabled-state tests; no public account directory. |
| T2 Data lifecycle | T0 | Runtime paths, PRAGMAs, migrations, snapshots, backup/restore, related tests | WAL-safe live state, atomic migration, validated archives, tag-fixture matrix and rollback evidence. |
| T3 Document workflows | T0 | Document/approval/version/export/CSV routes/actions and scoped queries | Shared validation, live-document RBAC, real approval actions, atomic mutations, large exports, deletion queue. |
| T4 Desktop trust | T1/T2 contract | Electron main/preload, credential store, loopback/shutdown/update integration | Fake-server rejection, minimal secret bridge, authenticated health/checkpoint, sandboxed fresh/upgrade tests. |
| T5 Frontend correctness | T1/T3 APIs | Components/hooks/pages/CSS without overlapping server files | Critical workflow bugs fixed; Playwright RTL/LTR, accessibility, cancellation, responsive evidence. |
| T6 Dependencies and cloud CI | T0 | Manifest/overrides, cloud-generated lockfile, pinned workflows/tools | Green production/full-tree audits, reproducible lockfile, reusable mandatory checks and retained artifacts. |
| T7 Measured optimization | T1–T6 correctness | FTS, query payloads, heavy imports/render hot paths | Same-fixture baseline/candidate raw samples and memory data; no authorization regression. |
| T8 Documentation and release | All mandatory tasks | README/changelog/guides/release notes/PR/tag/release | Verified claims only, independent review, green release gate, signed checksummed assets. |

Parallel edits must have disjoint files. Shared schema/seed/version files are serialized through the integrator. No agent may commit/push independently, run local builds/tests/scans, weaken a test, or claim another agent's result without diff and cloud verification.

## Phase 1 — stop release-blocking data and account risks

- [ ] Replace the published shared bootstrap password with unique per-install/account activation, remove public user enumeration, and reject unchanged passwords.
- [ ] Add server-side expiring/revocable sessions and actor/effective-user audit identity; revoke on password/admin reset and logout.
- [ ] Remove live WAL/SHM deletion; require isolated staged DB validation and offline restore application.
- [ ] Make pending migrations one SQL transaction and remove open-connection rollback copies/false success messages.
- [ ] Require verified atomic snapshots and fail backup/restore visibly on snapshot or stream errors.
- [ ] Resolve all critical/high dependency advisories with staged, cloud-generated lockfile updates and no force flag.
- [ ] Prevent release unless the same mandatory security/test/build gates pass.

**Exit criterion:** no critical authentication or data-loss finding remains open; baseline and candidate cloud checks are green; compatibility tests compare real data rather than only file existence.

## Phase 2 — authorization and document correctness

- [ ] Centralize server page/API permission and live-document visibility, including aggregates/exports/trash and disabled users.
- [ ] Make user deactivation/last-admin behavior safe and align UI controls with actual RBAC.
- [ ] Share upload/version validation; preserve per-version MIME/ext/page/OCR/thumbnail state; reject actions on trashed rows.
- [ ] Test real approval actions with transactional notification/audit and concurrent decisions.
- [ ] Fix ZIP finalization, CSV atomicity/parser behavior, permanent-deletion retries, report totals, and trash confirmation scope.
- [ ] Add durable OCR and storage-deletion jobs, current-version-only FTS synchronization, and real scanned-PDF rasterization.

**Exit criterion:** role/route/mutation matrices and full document workflows pass with no cross-department metadata leakage or partial writes.

## Phase 3 — Electron and supply-chain hardening

- [ ] Authenticate loopback server identity with a per-boot credential; exact health/origin/IPC validation and fake-server regression.
- [ ] Remove plaintext password retrieval from the general renderer bridge; canonical atomic secret migration and honest UI results.
- [ ] Force packaged sandbox, constrain external navigation, make `AUTH_SECRET` persistence atomic, and confine restore paths.
- [ ] Make checkpoint/shutdown outcomes accurate and await child exit; serialize updater snapshots through the authenticated server.
- [ ] Pin actions/container/tools/OCR inputs and baseline installers; generate SBOM/provenance and verify native x64 runtime behavior.
- [ ] Require an explicit publisher-signing decision. Do not describe an unsigned installer as publisher-verified.

**Exit criterion:** Windows fresh Setup and in-place upgrades pass with production sandbox, native DB/Sharp/PDF/Arabic OCR diagnostics, and no fake-server or secret-replay bypass.

## Phase 4 — frontend product quality

- [ ] Correct destructive confirmation/copy, disabled-user state, reports, notification deletion, search races/highlighting, and pagination.
- [ ] Fix scanner adoption/simulation/provenance, camera lifecycle/facing mode, upload cancellation/quick-create preservation, and duplicate submissions.
- [ ] Fix language/theme authority, accessible names/states/focus, grids/dialogs/forms/signature canvas, contrast, and failure/empty states.
- [ ] Implement actual ranged/bounded PDF behavior, visible thumbnails, cancellation, accessible text, rotation/fit/print.
- [ ] Remove misleading PDF/A/verification/quota/health claims unless backed by real functionality.
- [ ] Capture real Arabic/English responsive screenshots and accessibility evidence; replace stale artwork only with implemented UI.

**Exit criterion:** core workflows pass browser E2E and keyboard/axe checks in both directions, with no critical/serious accessibility issue and explicit error/loading/empty states.

## Phase 5 — measured performance and reliability

- [ ] Establish raw baseline measurements before optimizing; record environment, commit, fixtures, warmups, samples, and memory method.
- [ ] Replace per-query temporary FTS rebuilds only after correctness benchmarks; select required columns and paginate large lists.
- [ ] Bound PDF DPR/thumbnails/search work and upload/scanner/Mermaid/QR/AG Grid loading; clean up workers/object URLs/canvases.
- [ ] Index folder/selection maps and throttle upload progress; profile before changing component behavior.
- [ ] Measure backup/restore, cold startup, OCR, large exports, search, memory, and installer size on hosted runners.

**Exit criterion:** published before/after raw samples show the intended effect with spread and no correctness/security regression. Unstable runner measurements are reported as noise, not hidden.

## Phase 6 — documentation and release management

- [ ] Restore authentic v1.0.7 changelog history and update current download links/marketing credentials/security terminology.
- [ ] Produce bilingual README, migration/upgrade/backup/deployment/testing guides, contribution/security policies, and verified release notes.
- [ ] Choose semantic version from actual delivered changes (expected MINOR if functionality remains backward-compatible; security activation/session invalidation must be documented).
- [ ] Enforce tag/package/lock/README/notes equality, asset completeness, checksums, SBOM, and cloud run provenance.
- [ ] Obtain independent review of the actual diff and evidence: `ACCEPT`, `ACCEPT WITH FOLLOW-UPS`, or `REJECT`.
- [ ] Open the PR, verify actual checks, obtain release authorization, publish only after the complete gate, and verify final assets.

## Current blockers and explicit unknowns

- Baseline production audit is red and production build was skipped.
- No publisher signing secret is configured in repository Actions at audit time. A stable signed-release policy requires owner-provided certificate infrastructure; signed provenance alone is not Authenticode.
- Physical WIA hardware, cross-user Windows ACL behavior, and some browser/screen-reader combinations need dedicated evidence and must remain labelled accordingly.
- The available GitHub run metadata does not substantiate the historical v1.1.0 Windows gate claim; future releases must link their actual runs.
- No performance improvement is claimed yet because no same-workload candidate measurement exists.

The stable release remains blocked until all critical/high findings are fixed or formally mitigated with owner-approved residual risk, and every mandatory cloud check has a successful result.
