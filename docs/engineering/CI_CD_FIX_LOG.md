# CI/CD Fix Log — deprecated GitHub Actions runtime upgrades

Date: 2026-12-11
Branch: `agent/devops`
Scope: `.github/workflows/*.yml` pin updates only. No triggers, permissions,
timeouts, concurrency groups, artifact retention, or container/tool pins were
changed. No application code, tests, or docs outside this file were touched.

## Method

Every target version and commit SHA was verified against primary sources on
2026-12-10/11 before editing:

- Tag lists and peeled commit SHAs from `git ls-remote` per repository
  (annotated tags pinned by their `^{}` commit SHA, not the tag object).
- `action.yml` read at both the old and new tag for runtime (`runs.using`)
  and input-name compatibility.
- Release notes for each major boundary crossed
  (`/releases` bodies for checkout v5/v6/v7, setup-node v5/v6/v7,
  upload-artifact v5/v6/v7, download-artifact v5/v6/v7/v8,
  dependency-review-action v5, attest-build-provenance v4,
  action-gh-release v3).
- `github/codeql-action` `CHANGELOG.md` on `main` for the v3 deprecation
  announcement.

SHAs were checked to be commit SHAs: checkout, setup-node, upload-artifact,
download-artifact, and dependency-review-action tags are lightweight; the
codeql-action, sbom-action, and action-gh-release tags are annotated, so their
peeled `^{}` commit SHAs are pinned.

## Changes

### 1. actions/checkout v4.4.0 → v7.0.1 — 17 uses, all 8 workflows

- Old pin: `11d5960a326750d5838078e36cf38b85af677262 # v4` (node20)
- New pin: `3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1` (node24)
- Reason: the Node.js 20 runtime emits deprecation warnings on every job;
  v5.0.0 (2025-08-11) moved checkout to node24 and v7.0.1 (2026-07-20) is the
  latest stable release.
- Compatibility verified at v7.0.1 `action.yml`: `fetch-depth` and
  `persist-credentials` inputs are present and unchanged. The v7.0.0 fork-PR
  block applies only to `pull_request_target`/`workflow_run` checkouts, which
  no workflow here uses. The v6 persist-credentials storage change does not
  affect the `git push` performed by the lockfile jobs.
- Minimum runner version 2.327.1 (node24) — GitHub-hosted `ubuntu-latest` /
  `windows-latest` satisfy it.
- Label: CONFIRMED (source-verified). Verification required: one green CI run.

### 2. actions/setup-node v4.4.0 → v7.2.0 — 13 uses, all 8 workflows

- Old pin: `49933ea5288caeca8642d1e84afbd3f7d6820020 # v4` (node20)
- New pin: `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0` (node24,
  released 2026-12-02)
- Reason: Node.js 20 runtime deprecation warnings.
- Compatibility verified at v7.2.0 `action.yml`: `node-version-file` and
  `cache` inputs unchanged. The v5/v6 automatic-caching changes do not alter
  behavior for workflows that already pass `cache: npm` explicitly, as all
  uses here do.
- Label: CONFIRMED (source-verified). Verification required: one green CI run
  proving the npm cache still restores.

### 3. actions/upload-artifact v4.6.2 → v7.0.2 — 10 uses, 7 workflows

- Old pin: `ea165f8d65b6e75b540449e92b4886f43607fa02 # v4` (node20)
- New pin: `cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` (node24,
  released 2026-10-07)
- Reason: Node.js 20 runtime deprecation warnings. v6.0.0 is the release that
  made node24 the default runtime; v7 adds only opt-in direct uploads.
- Compatibility verified at v7.0.2 `action.yml`: `name`, `path`,
  `if-no-files-found`, `retention-days` inputs unchanged; `archive` defaults
  to the previous zipped behavior and is not set anywhere here.
- Label: CONFIRMED (source-verified). Verification required: confirm evidence
  artifacts still upload in the next CI run.

### 4. actions/download-artifact v4.3.0 → v8.0.2 — 2 uses, release.yml publish

- Old pin: `d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4` (node20)
- New pin: `9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2` (node24,
  released 2026-10-07)
- Reason: Node.js 20 runtime deprecation warnings; v8 pairs with
  upload-artifact v7.
- Compatibility verified at v8.0.2 `action.yml`: `name`/`path` by-name
  downloads still extract directly into `path` (the v5 path change affected
  only `artifact-ids` downloads, not used here). v8 also errors on digest
  mismatch by default instead of warning — a strict tightening that matches
  the publish job's existing manual SHA256 verification.
- Label: CONFIRMED (source-verified). Verification required: one non-publishing
  `workflow_dispatch` release-candidate run plus the next tag release.

### 5. github/codeql-action init/analyze/upload-sarif v3.39.6 → v4.39.6 — 3 uses, security.yml

- Old pin: `bd1677e6543e453c6fa94c1e3b3227af5a7d69d6 # v3` — identified as the
  v3.39.6 release commit (2026-12-09, PR #4384 backport), the final v3-line
  release; `init`/`upload-sarif` `action.yml` at that SHA declare
  `runs.using: node20`.
- New pin: `819595899d1cfe1cc8699600736abce75d59edb3 # v4.39.6` (released
  2026-12-09; `init`/`analyze`/`upload-sarif` all declare node24)
- Reason: official changelog entry 4.31.3 (13 Nov 2025): "CodeQL Action v3
  will be deprecated in December 2026. The Action now logs a warning for
  customers who are running v3 but could be running v4." This is the December
  2026 deprecation warning observed in run logs.
- Compatibility verified at v4.39.6 sub-action `action.yml` files:
  `init` inputs `languages` and `build-mode`, `analyze` input `category`, and
  `upload-sarif` input `sarif_file` are all present and unchanged. The
  removed/deprecated v4-era inputs (`add-snippets`, `cleanup-level`,
  `CODEQL_ACTION_CLEANUP_TRAP_CACHES`) are not used here. The minimum CodeQL
  bundle bump (v4.39.0) applies to the default bundle, which is what this
  workflow uses.
- Label: CONFIRMED (source-verified). Verification required: one scheduled or
  dispatched Security workflow run producing code-scanning alerts for both
  matrix languages (javascript-typescript, actions).

### 6. actions/dependency-review-action v4.9.0 → v5.0.1 — 1 use, security.yml

- Old pin: `2031cfc080254a8a887f58cffee85186f0e49e48 # v4.9.0` (node20)
- New pin: `bbc44d14a204704ccc493733616cd1e93a0321ec # v5.0.1` (node24,
  released 2026-11-17; v5.0.0 moved the runtime to node24)
- Reason: Node.js 20 runtime deprecation warnings.
- Compatibility verified at v5.0.1 `action.yml`: `fail-on-severity` and
  `license-check` inputs unchanged; `fail-on-severity: high` and
  `license-check: true` behavior preserved.
- Label: CONFIRMED (source-verified). Verification required: one PR that
  changes `package-lock.json` so the review job executes for real.

### 7. anchore/sbom-action v0.24.0 → v0.24.4 — 1 use, security.yml sbom job

- Old pin: `e22c389904149dbc22b58101806040fa8d37a610 # v0.24.0`
- New pin: `dfcb83b97731532d72be422cbc51ee64adb6fd56 # v0.24.4` (released
  2026-11-23, peeled commit SHA)
- Reason: supply-chain hygiene, not deprecation — v0.24.0 and v0.24.4 both run
  node24, so this job never emitted Node 20 warnings. v0.24.4 remediates 12
  known vulnerabilities in the action's own bundled dependencies and updates
  its default Syft to v1.57.2.
- Compatibility verified: input set identical at both tags
  (`file`, `format`, `output-file`, `syft-version`, `artifact-name`,
  `upload-release-assets`, `upload-artifact-retention` all present). The
  explicit `syft-version: v1.57.2` pin is retained and now equals the action's
  default.
- Label: CONFIRMED (inputs/runtime from source); PARTIAL (no functional change
  expected — verify the generated SBOM still passes
  `scripts/check-sbom-licenses.mjs` on the next run).

### 8. softprops/action-gh-release v2.6.2 → v3.0.5 — 1 use, release.yml publish

- Old pin: `3bb12739c298aeb8a4eeaf626c5b8d85266b0e65 # v2.6.2` (node20)
- New pin: `88b783939ccdbabad21b9a37510aed7fad5f2e60 # v3.0.5` (node24,
  released 2026-11-30, peeled commit SHA)
- Reason: Node.js 20 runtime deprecation warnings. The v3.0.0 release notes
  state v3 "moves the action runtime from Node 20 to Node 24" and that v2.6.2
  is the last Node 20-compatible line.
- Compatibility verified at v3.0.5 `action.yml`: `body_path`, `files`,
  `fail_on_unmatched_files`, `generate_release_notes`, and `prerelease`
  inputs used by the publish step are all present with unchanged semantics.
- Label: CONFIRMED (inputs/runtime from source); PARTIAL (publish path —
  verify on the next tag push; the non-publishing dispatch run exercises
  everything except this step).

## Verified as requiring no change

### actions/attest-build-provenance v3.0.0 — 1 use, release.yml publish

- Pin kept: `977bb373ede98d70efdf65b84cb5f73e068dcc2a # v3.0.0`
- It is a composite wrapper whose inner `actions/attest` step
  (`daf44fb950173508f38bd2406030372c1d1162b1`) already declares
  `runs.using: node24`, so it emits no Node 20 deprecation warning. There is
  no deprecation announcement for the v3 line; the v4 notes say existing v3
  users may continue on it. `subject-path` is the only input used and exists
  at both v3.0.0 and v4.2.2.
- Label: CONFIRMED (no action required). Revisit if GitHub announces v3
  deprecation.

### Pinned third-party identities — unchanged

- `trufflesecurity/trufflehog:3.100.1@sha256:9c7a8325…` container digest pin
  retained (secret-scan job).
- `syft-version: v1.57.2` tool pin retained (now matches the sbom-action
  default).
- `anchore/sbom-action`'s `# v0` comment retained: the repository publishes
  only a floating `v0` major tag; the pinned SHA carries the exact 0.24.4
  version.

## Verification required (repository-level)

- Push the branch and let the mandatory set run once: CI (lint/test/build),
  Security (dependency audit, secret scan, CodeQL, SBOM), Database
  compatibility, Browser E2E, Performance.
- Run `release.yml` via `workflow_dispatch` on a release candidate: this
  validates the new checkout/setup-node/download-artifact pins end to end
  without publishing (publish only fires on `v*` tags).
- Next `v*` tag: confirm `action-gh-release@v3.0.5` publishes the prerelease
  assets and that the digest check still passes.
- UNKNOWN: whether any self-hosted runners are attached to this repository.
  All new action runtimes require Actions Runner ≥ 2.327.1. GitHub-hosted
  runners satisfy this; if self-hosted runners exist they must be upgraded
  before merge.

## Non-goals / out of scope

- The `secret-scan` job failure is caused by one test fixture and is owned by
  a separate change; it is unrelated to these pin upgrades and was not touched
  here.
- The `ci.yml` lockfile job's manual-dispatch branch guard
  (`engineering/enterprise-modernization`) was left as-is; changing it would
  alter trigger coverage.
- No workflow was weakened to obtain green runs; the only behavioral
  tightening introduced is download-artifact v8's error-on-digest-mismatch
  default.
