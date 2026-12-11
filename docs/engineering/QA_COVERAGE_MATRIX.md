# QA Coverage Matrix

**Project:** EDMS Archive (Enterprise Document Management System)
**Branch:** `agent/qa`
**Purpose:** Record current coverage status, identify gaps, and provide explicit `CONFIRMED`, `PARTIAL`, or `UNKNOWN` labels for QA evidence.

---

## 1. Unit & Integration Coverage (Vitest)

| Category | Status | Confidence | Notes |
|---|---|---|---|
| **Critical guards** (`src/app/api/critical-guards.test.ts`, `src/lib/__tests__/session-signing.test.ts`) | CONFIRMED | High | Run via `npm run test:critical`; cover auth session validation and API hardening. |
| **Lib tests** (`src/lib/__tests__/`) | CONFIRMED | Medium-High | 29 test files covering FTS, pagination, OCR, barcode, PDF, CSV import, auth lifecycle, permissions, password, migration safety, search destinations, file validation, tesseract, WIA devices, OCR jobs durability, document text formats, login throttle, Arabic i18n, barcode scanner, scoped pagination authorization, PDF real-engine, upgrade safety, thumbnails, pgp, reports, csv-import, server access, and future-schema rejection. Thresholds set at 30% lines/functions/branches/statements. |
| **Component tests** (`src/components/**`) | CONFIRMED | Medium | Includes empty-state, page-error, ui-ux-hardening, trash-client, page-skeleton, reports-client, documents-selection, format-locale, template-validation, OCR polling, search-request, highlight, versions-tab-content, pdf-reliability-helpers, viewer-controls, doc-viewer cleanup, and upload cancellation. |
| **Action tests** (`src/actions/__tests__/`) | CONFIRMED | Medium | Approvals workflow, notifications, documents hardening, users. |
| **API route tests** (`src/app/api/*/__tests__/`) | CONFIRMED | Medium | Backup-restore safety, phase1-2-3 hardening, restore-upload-token, backup-restore, folder route, quick folder, documents export-selected (manifest, xlsx), import-csv, phase1-2-3 hardening. |
| **Electron main tests** (`electron/main.test.cjs`) | CONFIRMED | Medium | 18 top-level tests (17 executed, 1 skipped on Windows) covering loopback IPC, exact health identity, external navigation approval, secure migration, secure deletion, manifest shape, formatVersion, storage/scripts restore, configPath rejection, incomplete journal rollback, rollback failure, symlink rejection, missing staged database, subsequent restore cleanup, AUTH_SECRET upgrade, startup log redaction, streaming redaction, credential-store cleanup. |
| **Script tests** (`scripts/workspace-file.test.mjs`) | CONFIRMED | Medium | CI report path containment and outside-rejection tests. |
| **Overall coverage thresholds** | PARTIAL | Medium | Vitest reports 30% thresholds but actual coverage % is not tracked in CI; baseline not enforced. |
| **Coverage gap summary** | UNKNOWN | Medium | No CI job publishes coverage reports or compares against a baseline. |

---

## 2. Missing E2E User Journeys

| Journey | Status | Confidence | Notes |
|---|---|---|---|
| Admin bootstrap & onboarding (first-run wizard) | PARTIAL | High | `auth.setup.ts` covers fresh admin activation and old-secret rejection, but does not cover password reset flow, MFA, or role-based redirect after onboarding. |
| Document upload with OCR and status polling | PARTIAL | Medium | `documents.spec.ts` uploads a PDF and checks preview/download, but does not cover OCR result validation, OCR failure/retry, or multi-document batch upload. |
| Search & filter with facets | UNKNOWN | Medium | No E2E test queries search results with facet filters, date ranges, or department scoping. |
| Multi-user collaboration (shared document, concurrent edits) | UNKNOWN | Low | No multi-user E2E scenario exists. |
| Document export (PDF/XLSX) from UI | PARTIAL | Medium | Download workflow covered in `documents.spec.ts` but not export via UI buttons/context menu. |
| Trash/restore cycle (move to trash, purge, restore) | UNKNOWN | Low | No E2E test covers the full trash → purge → restore journey. |
| User authentication flow (login, session persistence, logout) | CONFIRMED | High | `auth.setup.ts` and `helpers.ts` cover login, logout, session revocation, and credential replay. |
| Language switching (AR/RTL + LTR) | CONFIRMED | High | `i18n-a11y.spec.ts` confirms RTL/LTR synchronization and axe-core critical/serious violation checks. |
| Scanner simulation with consent | CONFIRMED | High | `i18n-a11y.spec.ts` verifies explicit consent checkbox for simulated scans. |
| Backup and verified restore | CONFIRMED | High | `documents.spec.ts` validates backup zip integrity and manifest. |

---

## 3. Missing Performance Evidence

| Artifact | Workflow | Status | Confidence | Notes |
|---|---|---|---|---|
| `search-benchmark.json` (10k documents, 7 iterations) | `.github/workflows/performance.yml` | PARTIAL | Medium | Workflow is defined and produces the artifact, but runs on a weekly cron and has not been executed against the current codebase; results are not published as CI artifacts on every push. |
| Bundle size analysis (`bundle-sizes.json`, `.next/analyze/`) | `.github/workflows/performance.yml` | PARTIAL | Medium | `bundle-analysis` job builds and measures, but again only on schedule/workflow_dispatch; not tied to pull-request validation. |
| Performance regression detection | UNKNOWN | Low | No CI step compares new bundle/benchmark results against a baseline; no fail-on-regression gate. |
| E2E page-load timing (First Contentful Paint, Time to Interactive) | UNKNOWN | Low | No Playwright performance metrics collected; `trace: "retain-on-failure"` is the only hint. |

---

## 4. Missing Accessibility / RTL Evidence

| Area | Test Coverage | Status | Confidence | Notes |
|---|---|---|---|---|
| **ARIA labeling** across primary forms | Partial | Medium | Only the language-switching toggle and file upload zone have explicit `role="button"`/`role="checkbox"` checks in E2E; rest of forms unvalidated. |
| **Screen reader order** (reading flow) | UNKNOWN | Low | No `aria-roledescription`, `aria-label`, or sequential focus order E2E assertions. |
| **High contrast mode** | UNKNOWN | Low | No tests for contrast-aware rendering. |
| **RTL layout shifts** (Arabic UI) | CONFIRMED | High | `i18n-a11y.spec.ts` verifies `html` `lang` and `dir` attributes on language switch, and passes axe-core critical/serious checks for both AR and EN. |
| **Keyboard navigation** (Tab order, Escape modals) | PARTIAL | Medium | Some component tests exist; no end-to-end tab-order or focus-trap validation. |
| **Color contrast** (automated axe checks) | CONFIRMED | High | `i18n-a11y.spec.ts` filters for `critical` and `serious` only; no violations reported in the two-language test. |
| **Focus management** on dialogs/modals | UNKNOWN | Low | No E2E assertions for focus return or trap behavior. |

---

## 5. Missing Failure-Recovery Evidence

| Scenario | Coverage | Status | Confidence | Notes |
|---|---|---|---|---|
| **Interrupted build / corrupted DB on startup** | UNKNOWN | Low | Electron tests cover some restore patterns, but no E2E simulation of crash during document upload or middleware error. |
| **API rate-limiting / throttle reset** | UNKNOWN | Low | `login-throttle.test.ts` exists unit-side; no E2E test triggers throttle and verifies UI feedback. |
| **Concurrent signature capture** | PARTIAL | Medium | `documents.spec.ts` sends two concurrent `/api/signatures` posts and verifies idempotency, but no UI-level conflict resolution test. |
| **Backup restore from zip** | UNKNOWN | Low | Backup zip verified in E2E, but no test restores the backup into a fresh instance and verifies data integrity. |
| **Storage directory corruption** | UNKNOWN | Low | No E2E or electron test simulates missing/corrupt storage files on boot. |
| **Invalid PDF preview / failure case** | UNKNOWN | Low | Only valid PDFs tested; no E2E test for corrupted or non-PDF upload. |
| **Session expiry and re-auth** | CONFIRMED | High | `auth.setup.ts` simulates cookie replay and verifies 401/403 on protected API after logout. |

---

## 6. Explicit Labels Summary

| Label | Meaning | Usage |
|---|---|---|
| `CONFIRMED` | Deterministic gate exists in the tree; hosted run evidence must be read from the run URL separately. | Unit tests, electron main tests, i18n-a11y E2E, auth setup, backup verification. |
| `PARTIAL` | Test exists but has gaps (missing variations, edge cases, or not integrated into CI). | Coverage thresholds, some E2E journeys, performance artifact generation. |
| `UNKNOWN` | No test or evidence found for this scenario. | Many E2E journeys, performance regression detection, accessibility beyond RTL, failure-recovery simulations. |

---

## 7. Overall QA Health

- **Unit/Integration:** 30% coverage thresholds; 77 test files across vitest, electron, scripts, and Playwright specs. No hosted run is attached to this document yet.
- **E2E:** 3 meaningful Playwright tests (auth, documents, i18n-a11y); journeys incomplete. The suite is wired into CI for pull requests and pushes to `main`/`master`, but no hosted run has yet been attached to this branch.
- **Performance:** Workflows defined and artifact-producing; not executed on every push; no regression baseline.
- **Accessibility:** RTL/LTR switching and axe-core checks confirmed for critical/serious; broader a11y unassessed.
- **Failure Recovery:** Electron tests model some restore-interruption scenarios; E2E failure-recovery absent.