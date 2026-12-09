# EDMS Archive upgrade and compatibility policy

Current released version at audit: **1.1.0**. Current runtime schema target: **3**. Baseline compatibility claims are not accepted as evidence until the gates below pass.

## Supported installation identity

Preserve `appId: sa.edms.archive`, `executableName: edms-archive`, NSIS per-user install behavior, `deleteAppDataOnUninstall: false`, existing `%APPDATA%` user-data roots, database/storage/scripts locations, document keys, user IDs, and update feed identity. Portable mode has separate writable-state behavior and requires its own tests.

Do not regenerate `AUTH_SECRET`, move storage, rewrite release history, or delete old data during an ordinary upgrade. Existing non-default password hashes and all user-owned records/files must remain byte-for-byte unless a reviewed migration explicitly requires a security change.

## Baseline schema and release matrix

| Source | Evidence at baseline | Required candidate proof |
|---|---|---|
| Fresh installation | Non-atomic seed inserts demo departments/documents and a shared-password admin. | Transactional essential bootstrap with unique one-time admin credential; no production demo injection; successful forced password change and second boot. |
| v1.0.0 | Public installer exists. Windows workflow tests only file preservation and candidate health; unit fixture is synthetic rather than tag-faithful. | Exact tag-derived DDL/data fixture plus real published-installer upgrade; full row/file comparison, old login and document access. |
| v1.0.1–v1.0.5 | Historical tags, but no corresponding public releases found. | Test schema fixtures where supported, but document them as unreleased historical tags, not downloadable supported releases. |
| v1.0.6 | Public release; schema blob is reported identical to v1.0.0 family in read-only history inspection. | Exact fixture plus real-installer representative upgrade. |
| v1.0.7 | Public latest stable before v1.1.0; schema family aligns, but release test does not cover it. | Mandatory latest-stable real-installer upgrade with preserved users, credentials, approvals, audit, versions, files, and settings. |
| v1.1.0 | Current production release and baseline commit. | Current→candidate test with real v1.1.0 data, nonempty WAL, unique-bootstrap security migration, and repeated boot. |
| Future `user_version > TARGET` | Currently not rejected safely. | Refuse boot/migration with unchanged DB and an actionable downgrade/recovery message. |

Read-only history found that v1.0.0 through v1.0.7 reference the same `src/db/schema.ts` blob and no DDL change in `src/lib/seed.ts`. Existing migration tests instead fabricate a different pre-auth/pre-soft-delete schema with literal timestamp defaults. Those tests are useful extra legacy shapes but are not proof of authentic tag upgrades.

## Migration invariants

1. Create and verify a pre-migration `VACUUM INTO` snapshot whenever an online migration is required. Abort migration if no verified snapshot can be created.
2. Check integrity before and after migration. Enforce foreign keys on the actual connection before `BEGIN`; do not tolerate failed required PRAGMAs.
3. Run all pending schema/data steps in one `BEGIN IMMEDIATE` transaction. On any error, issue `ROLLBACK` and preserve the original failure; never copy a snapshot over an open connection.
4. Keep additive, idempotent object reconciliation separate from numbered data migrations. Reject unsupported future schema versions before writing.
5. Preserve IDs, relationships, timestamps, password hashes, document/version keys, and audit history. Resolve legacy username collisions deterministically before unique indexing and record the reviewed delta.
6. Verify fresh-versus-upgraded schema parity using `sqlite_master`, `table_info`, `foreign_key_list`, and `index_list`. Include constraints, nullability, defaults, and indexes, not just table names.
7. Write `app-version.json` atomically only after successful commit and integrity verification. A repeated boot must make no unintended data changes.
8. Never silently discard records to make a constraint or test pass. If safe automatic migration cannot be proven, block release and provide a manual recovery procedure.

## Authentication security migration

UID-only cookies have no revocation record. The candidate may invalidate those legacy cookies once as an explicit security migration; users must log in again. Existing valid non-default password hashes remain unchanged.

Accounts with no password or accounts still using the published forced-change bootstrap flow must receive unique one-time credentials through an owner-only file/channel. Do not reuse `12345678`, expose account directories publicly, print credentials into CI logs/artifacts, or regenerate secrets for users who already completed password setup. Record this exception clearly in release notes because it is a security-driven activation change, not silent data loss.

Server-side sessions must store random session IDs, effective user, real actor for impersonation, creation/expiry, and revocation. Password change/reset, deactivation, and logout must revoke the appropriate records. Session migration must not preserve replayable legacy UID cookies merely for convenience.

## Backup and snapshot compatibility

- One canonical runtime-path resolver must honor `DATABASE_URL`, `EDMS_DATA_DIR`, `EDMS_STORAGE_DIR`, and `EDMS_SCRIPTS_DIR` consistently.
- Online snapshots use `VACUUM INTO` and are validated by an isolated connection. A failed snapshot is a failed operation, not permission to raw-copy live DB/WAL files.
- Restorable DB validation includes SQLite readability, `integrity_check`, `foreign_key_check`, expected core tables, and supported `user_version`. A magic header alone is insufficient.
- Existing backups may contain DB+WAL. Stage them under pending names, validate the complete generation, and normalize safely. Never delete live sidecars in a request handler.
- Backup and restore limits must be compatible. A successful backup must never create an archive the same release refuses to restore.
- Restoring database and storage is a single logical generation. Stage all selected parts, require a verified safety snapshot, and apply under a boot journal with rollback copies. A crash must recover either the complete old generation or the complete validated new generation.

## Interrupted-upgrade recovery procedure

The current baseline cannot honestly guarantee automatic zero-data-loss rollback. Until the corrected path passes testing, use this conservative procedure:

1. Stop EDMS and ensure the Next/Tesseract/PowerShell child processes have exited.
2. Copy the entire user-data directory, including DB, WAL, storage, scripts, version metadata, and auth-secret material, to a separate owner-only location. Do not copy only `edms.db` while WAL may contain commits.
3. Preserve the installer and exact release metadata used before the upgrade.
4. If boot fails, do not repeatedly start the application or accept a success message based only on snapshot existence.
5. With the application stopped, restore the complete copied generation to its original location and verify DB integrity plus representative user/document access before restarting the old release.
6. If a verified `VACUUM INTO` snapshot is used instead, restore it only while all DB connections are closed, remove obsolete sidecars in that offline state, reopen, and run integrity/FK checks.
7. Escalate any checksum mismatch, failed validation, or missing document bytes as a release-blocking incident; do not overwrite the last known-good copy during diagnosis.

The candidate must automate the safe parts of this procedure and test crash recovery at every journal step before claiming automatic recovery.

## Release compatibility gate

A release is blocked until all of the following have successful GitHub-hosted evidence:

- Fresh install and every supported tag-derived fixture migration.
- Current deployed v1.1.0 and latest published stable v1.0.7 real-installer upgrades.
- Repeated boot and interrupted migration/journal recovery.
- Exact before/after record and file manifests with reviewed deltas only.
- Existing non-default authentication and one-time activation behavior.
- Existing document/version download, metadata, approvals, audit, permissions, departments, tags, signatures, and settings.
- Backup creation before migration and restoration into a clean environment.
- Custom database path, WAL-only rows, foreign-key/integrity checks, and rollback/restoration failure paths.
- Stable app/install/update identifiers and byte-identical `AUTH_SECRET` across ordinary upgrades.

Any unrun matrix entry is **unverified**, not passed. Any failed critical compatibility check stops publication.
