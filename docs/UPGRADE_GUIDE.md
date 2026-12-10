# Upgrade guide

The upgrade preserves the existing application/install identifiers, user-data locations, document keys, database records, and completed password hashes. It does not silently move storage, regenerate `AUTH_SECRET`, or delete old user data.

## Supported paths

Target verification covers fresh installation, v1.0.0, v1.0.6, v1.0.7, and the currently deployed v1.1.0. Historical tags v1.0.1–v1.0.5 have schema fixtures but no corresponding public releases; they are not advertised as downloadable supported releases.

A path is supported only after its GitHub-hosted migration and Windows tests pass. See `docs/UPGRADE_COMPATIBILITY.md` for the release-gate matrix and current evidence status.

## Before upgrading

1. Close EDMS and let its Next/Tesseract/PowerShell child processes exit.
2. Create a verified backup from Settings. Keep the ZIP outside the EDMS user-data directory.
3. For an extra offline copy, include the database, `-wal`/`-shm` if present, storage, scripts, version metadata, and `auth_secret`. Do not copy only `edms.db` while WAL may contain committed transactions.
4. Confirm the candidate installer SHA-256 and, for a signed stable release, its Authenticode publisher certificate.
5. Review the release notes for schema and activation changes.

Never install over a running database server, force-delete WAL files, or restore one part of a backup over another generation.

## Install and first boot

Run the new Windows x64 installer without uninstalling the old version. The stable `appId`, executable identity, per-user NSIS behavior, and `deleteAppDataOnUninstall:false` setting are preserved.

On first boot the application:

1. Applies any fully staged, validated pending restore before starting Next. A failed or incomplete journal fails closed rather than opening mixed data.
2. Reuses the persisted `AUTH_SECRET` byte-for-byte.
3. Creates and validates a `VACUUM INTO` pre-migration snapshot when required.
4. Runs pending migrations in one transaction and checks integrity/foreign keys before commit.
5. Writes the new application/schema version only after a successful commit.

If boot fails, do not repeatedly restart or delete pending files. Follow the recovery procedure below and inspect the retained logs and snapshots.

## Authentication changes

### New installations

Exactly one essential department and administrator are created; no demo documents or demo personas are inserted in production. The initial password is a unique random one-time value stored in `data/bootstrap-credentials.json` with owner-only permissions. It is not `12345678` and is never printed into logs.

The Electron shell may display this local hand-off to the device owner. On a server deployment, the operator reads the file directly on the server. The login page does not expose a list of accounts.

Choose a different personal password on first login. Successful activation consumes the bootstrap entry and deletes the file when empty. The historical shared password no longer works.

### Existing installations

- Completed password hashes are preserved.
- Users with no password and users still using the historical shared forced-change password receive unique activation entries in the same owner-only file.
- Administrator-issued non-default temporary hashes are preserved.
- UID-only cookies are intentionally invalidated; users log in again with their existing password.
- New/reset passwords must differ from the current password, meet the minimum length, and never reuse the historical shared value.

This is a security migration, not silent data loss. Test account activation before declaring the upgrade usable.

## Schema v5 additions

Schema 4 adds revocable sessions. Schema 5 adds durable OCR jobs and persistent FTS5. These are additive changes; existing users, documents, versions, approvals, departments, permissions, tags, signatures, audit records, settings, and file references remain in place.

The migration backfills derived OCR/index state and repairs safe additive schema gaps. Unsupported future schema versions are rejected before any write.

## After upgrading

Verify all of the following before returning to production:

- Existing administrator and user authentication, including forced activation where applicable.
- Existing document/version preview and download, metadata, tags, folders, departments, and confidentiality rules.
- Approval history/pending decisions, notifications, signatures, and audit logs.
- Backup creation and a test restoration into a clean environment.
- Second application restart with no further record changes and byte-identical `AUTH_SECRET`.
- Real PDF/Arabic OCR and thumbnail generation on the packaged Windows runtime.

## Recovery

1. Stop EDMS and all child processes.
2. Preserve the failed state and logs for diagnosis; do not overwrite the last known-good backup.
3. Restore the complete prior user-data generation while the application is stopped. Do not mix a new database with old storage or vice versa.
4. Remove obsolete sidecars only while every database connection is closed, then reopen and run integrity and foreign-key checks.
5. Start the previous known-good release and verify login plus representative documents before resuming service.
6. If a pending restore journal exists, allow the corrected boot hook to recover it once. If rollback itself fails, keep the application stopped and use the offline backup; do not delete the journal or rollback copies.

If a migration or recovery cannot be proven safe, stop the upgrade and report a release-blocking incident with sanitized logs, versions, and checksums.
