# Database Compatibility Matrix

**Current release**: 1.1.0  
**Current runtime schema target**: 5 (`TARGET_SCHEMA_VERSION` in `src/lib/upgrade-engine.ts`)  
**Latest local migration version**: 5 (`LATEST_SCHEMA_VERSION` in `src/lib/seed.ts`)  
**Baseline audit commit**: `c26e1ec12a749fbac336f960ab405ec874cf433c` (`main`, `v1.1.0`)  
**Matrix date**: 2026-12-10  

---

## Legend

| Label | Meaning |
|-------|---------|
| **CONFIRMED** | GitHub-hosted CI evidence exists: migration runs, integrity/FK checks pass, pre/post row+file manifests match with reviewed deltas only, repeated boot makes no changes, snapshot created and validated. |
| **PARTIAL** | Some automated test coverage exists (unit/integration), but at least one release-gate requirement is missing: real-installer upgrade, exact tag-derived fixture, WAL preservation proof, backup/restore round-trip, or interrupted-migration recovery. |
| **UNKNOWN** | No automated evidence in CI. May have documentation claims or local-only verification. Treated as unverified for release gating. |
| **NOT_APPLICABLE** | Path explicitly not supported (e.g., no public release, downgrade not offered). |

> **Rule**: An unrun matrix entry is **UNKNOWN**, not passed. A failed critical compatibility check stops publication. Zero data loss cannot be claimed without direct run evidence for that path.

---

## Supported Upgrade Paths

| Source → Target | Source schema (`user_version`) | Target schema | Public release? | Status | Evidence summary |
|-----------------|-------------------------------|---------------|-----------------|--------|------------------|
| Fresh install → 1.1.0 | (none) | 5 | Yes | **CONFIRMED** | `boot-seed.test.ts`: schema created on first boot, login page queries succeed, repeated `register()` is idempotent, unique bootstrap credential generated, no demo data in production mode. |
| v1.0.0 → 1.1.0 | 0 | 5 | Yes (v1.0.0 tag) | **PARTIAL** | `migration-safety.test.ts` uses a **synthetic** v1.0.0 fixture (pre-auth, pre-soft-delete, literal `CURRENT_TIMESTAMP`). Authentic tag-derived DDL/data fixture **not tested**. Real published-installer upgrade **not tested**. |
| v1.0.1 → 1.1.0 | 0 | 5 | No (historical tag only) | **NOT_APPLICABLE** | No public release. Schema fixture exists but not a supported downloadable upgrade path. |
| v1.0.2 → 1.1.0 | 0 | 5 | No (historical tag only) | **NOT_APPLICABLE** | No public release. |
| v1.0.3 → 1.1.0 | 0 | 5 | No (historical tag only) | **NOT_APPLICABLE** | No public release. |
| v1.0.4 → 1.1.0 | 0 | 5 | No (historical tag only) | **NOT_APPLICABLE** | No public release. |
| v1.0.5 → 1.1.0 | 0 | 5 | No (historical tag only) | **NOT_APPLICABLE** | No public release. |
| v1.0.6 → 1.1.0 | 0 | 5 | Yes (v1.0.6 release) | **UNKNOWN** | Read-only history reports schema blob identical to v1.0.0 family. **No fixture test, no real-installer upgrade test in CI.** |
| v1.0.7 → 1.1.0 | 0 | 5 | Yes (v1.0.7 release, latest stable) | **UNKNOWN** | **Mandatory** per release gate. No fixture test, no real-installer upgrade test in CI. |
| v1.1.0 → 1.1.0 (reinstall/upgrade) | 5 | 5 | Yes (current deployed) | **PARTIAL** | `upgrade-safety.test.ts`: double boot preserves all rows/files byte-for-byte. **No real v1.1.0 data fixture test, no WAL preservation proof, no unique-bootstrap security migration test.** |
| Future `user_version` > 5 → 1.1.0 | >5 | 5 | N/A | **PARTIAL** | `src/lib/__tests__/future-schema-rejection.test.ts` now exercises the rejection path, but no hosted run has yet attached evidence for it. |

---

## Migration Steps Covered by Automated Tests

| Migration step | From version | To version | Test coverage | Notes |
|----------------|--------------|------------|---------------|-------|
| Base DDL + auth columns (`password_hash`, `must_change_password`, `username`) + unique username index with collision resolution | 0 | 1 | `migration-safety.test.ts` (synthetic v1.0.0 fixture) | Username backfill from email local-part, deterministic collision resolution tested. |
| Soft-delete + metadata columns (`deleted_at`, `deleted_by_id`, `keywords`, `source`, `notes`, `doc_type`, `doc_type_id`) + indexes | 1 | 2 | `migration-safety.test.ts` | Additive columns only, no data transformation. |
| `ocr_text` column + `CURRENT_TIMESTAMP` literal repair + `doc_type_id` backfill | 2 | 3 | `migration-safety.test.ts` | Literal timestamp repair across 12 tables tested indirectly. `doc_type_id` backfill where exact name match exists. |
| Server-side sessions table (`sessions`) with effective user, real actor, expiry, revocation | 3 | 4 | `migration-safety.test.ts` | New table only, no legacy session migration (UID-only cookies intentionally invalidated). |
| Durable `ocr_jobs` table + persistent `documents_fts` (FTS5) + triggers + derived-state backfill | 4 | 5 | `migration-safety.test.ts`, `fts-persistent.test.ts` | `ocr_jobs` backfills from `ocr_processed` state. FTS rebuild via `INSERT INTO documents_fts(documents_fts) VALUES('rebuild')`. |
| Idempotent additive reconciliation (columns, indexes, triggers) on every boot | Any | Current | `upgrade-safety.test.ts`, `boot-seed.test.ts` | `reconcileAdditiveSchema()` runs after numbered migrations. Safe to repeat. |

---

## Release-Gate Requirements vs. Current Evidence

| Requirement (from `UPGRADE_COMPATIBILITY.md` § Release compatibility gate) | Current evidence | Status |
|-----------------------------------------------------------------------------|------------------|--------|
| Fresh install and every supported tag-derived fixture migration | Fresh: **CONFIRMED** (boot-seed). v1.0.0: **PARTIAL** (synthetic only). v1.0.6, v1.0.7: **UNKNOWN**. | **PARTIAL** |
| Current deployed v1.1.0 and latest published stable v1.0.7 real-installer upgrades | **UNKNOWN** — no Windows installer upgrade tests in CI. | **UNKNOWN** |
| Repeated boot and interrupted migration/journal recovery | Repeated boot: **CONFIRMED** (upgrade-safety). Interrupted migration: **UNKNOWN** — no crash-injection test. | **PARTIAL** |
| Exact before/after record and file manifests with reviewed deltas only | `migration-safety.test.ts` checks row counts, key fields, file existence. **No full manifest diff (checksums, all columns, audit logs, approvals, tags, versions, settings).** | **PARTIAL** |
| Existing non-default authentication and one-time activation behavior | `migration-safety.test.ts` verifies `mustChangePassword=1` and password hash backfill. **No test for admin-issued non-default temporary hashes preservation.** | **PARTIAL** |
| Existing document/version download, metadata, approvals, audit, permissions, departments, tags, signatures, settings | Row counts and key fields checked. **No download/preview test, no approval/audit/signature/permission preservation test.** | **PARTIAL** |
| Backup creation before migration and restoration into a clean environment | **UNKNOWN** — no backup/restore round-trip test in migration matrix. | **UNKNOWN** |
| Custom database path, WAL-only rows, foreign-key/integrity checks, rollback/restoration failure paths | Custom path: **UNKNOWN** (D-07). WAL-only rows: **UNKNOWN** (D-03). FK/integrity: **PARTIAL** (verified in migration-safety). Rollback failure: **UNKNOWN** (D-02). | **PARTIAL** |
| Stable app/install/update identifiers and byte-identical `AUTH_SECRET` across ordinary upgrades | **UNKNOWN** — no test verifies `AUTH_SECRET` preservation across upgrade. | **UNKNOWN** |

---

## Data-Preservation Evidence Required Before Release

For each **CONFIRMED** claim, the following GitHub-hosted artifacts must exist:

1. **Pre-migration manifest**: Complete row dump (all tables, all columns) + file checksums (SHA-256 of every storage file) + `sqlite_master` + `table_info` + `foreign_key_list` + `index_list` for the source fixture.
2. **Post-migration manifest**: Same complete dump after `ensureSeeded()` completes.
3. **Reviewed delta**: Explicit list of allowed changes (e.g., `username` backfill, `created_at` timestamp repair, `doc_type_id` backfill, `password_hash`/`must_change_password` for rotated accounts, new `sessions`/`ocr_jobs`/`documents_fts` rows, new indexes/triggers). **No other changes permitted.**
4. **Snapshot proof**: `VACUUM INTO` snapshot created, validated by isolated connection (`integrity_check`, `foreign_key_check`, core tables, supported `user_version`), and retained in `backups/pre-upgrade/`.
5. **Repeated boot proof**: Second `ensureSeeded()` call produces **identical** post-migration manifest (byte-for-byte rows and files).
6. **Boot log**: No errors, no unexpected writes, `app-version.json` updated atomically only after successful commit.
7. **Real-installer upgrade proof** (for v1.0.6, v1.0.7, v1.1.0): Published Windows installer run over authentic release data, not a synthetic fixture.

> **Current gaps**: Items 1, 3, 4 (for v1.0.6/v1.0.7), 6, and 7 have **no CI evidence** for any path except the synthetic v1.0.0 fixture in `migration-safety.test.ts`.

---

## Missing / Unverified Paths (Explicitly UNKNOWN)

| Path | Why unknown | What would prove it |
|------|-------------|---------------------|
| v1.0.6 → 1.1.0 (real installer) | No fixture, no installer test | Tag `v1.0.6` DDL/data fixture + published `.exe` upgrade on Windows runner |
| v1.0.7 → 1.1.0 (real installer) | No fixture, no installer test | Tag `v1.0.7` DDL/data fixture + published `.exe` upgrade on Windows runner |
| v1.1.0 → 1.1.0 (real deployed data) | Only synthetic double-boot test | Real v1.1.0 production-like fixture (WAL, nonempty, approvals, signatures, OCR jobs, FTS) |
| Future-schema rejection (`user_version` > 5) | Code throws but untested | Fixture with `PRAGMA user_version = 6` + verify boot fails, DB unchanged, actionable message |
| Interrupted migration at each step | No crash injection | Fail injection in every `MIGRATIONS[n].up()` and `reconcileAdditiveSchema()`; verify rollback, snapshot retained, old generation recoverable |
| Backup/restore round-trip | Separate tests exist but not in migration matrix | Create backup pre-migration, migrate, restore backup into clean env, verify manifests match |
| Custom `DATABASE_URL` / `EDMS_DATA_DIR` | D-07 finding | Round-trip database outside default data dir with only env vars set |
| WAL preservation during snapshot | D-03 finding | Uncheckpointed commits + concurrent writers + `VACUUM INTO` + restore + compare every row |
| `AUTH_SECRET` byte-identity across upgrade | Not tested | Verify `auth_secret` file unchanged after real-installer upgrade |

---

## Test Files Referenced

| Test file | Covers | Matrix paths |
|-----------|--------|--------------|
| `src/lib/__tests__/boot-seed.test.ts` | Fresh install schema creation, login page query, idempotent re-registration | Fresh → 1.1.0 |
| `src/lib/__tests__/migration-safety.test.ts` | Synthetic v1.0.0 (schema 0) → current (schema 5), snapshot creation, integrity/FK, row/file preservation, snapshot pruning | v1.0.0 → 1.1.0 (synthetic only) |
| `src/lib/__tests__/upgrade-safety.test.ts` | Double boot idempotency, user password change persistence, file hash stability | v1.1.0 → 1.1.0 (synthetic) |
| `src/lib/__tests__/fts-persistent.test.ts` | FTS5 trigger synchronization, rebuild, concurrent write/search | Migration 5 FTS backfill |
| `src/lib/__tests__/ocr-jobs-durable.test.ts` | OCR job lifecycle, lease recovery, deduplication | Migration 5 OCR jobs backfill |

---

## Recommendations to Reach CONFIRMED

1. **Add tag-derived fixtures** for v1.0.0, v1.0.6, v1.0.7 (exact DDL/data from Git tags) to `src/lib/__tests__/fixtures/` and extend `migration-safety.test.ts` to parameterize over them.
2. **Add Windows installer upgrade tests** in a dedicated workflow (e.g., `.github/workflows/upgrade-compatibility.yml`) that downloads the published `.exe` for v1.0.6, v1.0.7, v1.1.0, installs over a fixture, and runs the manifest comparison.
3. **Add crash-injection tests** for interrupted migration at every numbered migration and reconciliation step.
4. **Attach a hosted run for the future-schema rejection test** (`user_version = 6` fixture).
5. **Add backup/restore round-trip test** into the migration matrix workflow.
6. **Add `AUTH_SECRET` preservation test** and custom `DATABASE_URL` test.
7. **Generate and publish pre/post manifests** (JSON with row counts, checksums, schema parity) as CI artifacts for every tested path.

---

## Change Log

| Date | Author | Change |
|------|--------|--------|
| 2026-12-10 | Agent 3 (Database, Migration & Data Integrity Engineer) | Initial matrix created from audit baseline `c26e1ec`, migration-safety.test.ts, upgrade-safety.test.ts, boot-seed.test.ts, UPGRADE_COMPATIBILITY.md, DATABASE_MIGRATIONS.md, ENGINEERING_AUDIT.md. All claims reflect current CI evidence only. |

---

**End of matrix.** This document must be updated from reviewed diffs and GitHub-hosted run evidence only. Local claims, documentation assertions, or unrun test code do not change a label.