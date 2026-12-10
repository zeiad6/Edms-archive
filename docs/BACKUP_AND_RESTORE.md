# Backup and restore

The backup format is a ZIP containing `manifest.json` and selected `database`, `storage`, `scripts`, and optional `config` parts. Secrets such as `.env` files and bootstrap credentials are not exported. Packaged configuration is included only when an explicit non-secret source exists.

## Creating a backup

Only a user with `settings.manage` can create or restore a backup.

The backup route:

1. Resolves the actual database using `DATABASE_URL` and `EDMS_*` paths.
2. Creates a `VACUUM INTO` snapshot and validates it through an isolated connection.
3. Verifies that document/version/thumbnail references are regular files confined to the storage root.
4. Refuses unreadable sources, excessive entry counts/expanded size, and archives that could exceed restore limits.
5. Streams the snapshot and files with fatal source/archiver error propagation. It never falls back to copying a live DB/WAL or silently skipping a failed file.

Keep backups outside the live user-data directory and protect them as confidential records. A SHA-256 or validated ZIP manifest proves integrity, not publisher identity.

## Validation before restore

The restore route has an inspection phase and an apply-staging phase. The apply phase requires `confirmRestart=true` and a successful safety snapshot. It never deletes or modifies live `edms.db`, WAL, or SHM files.

Database validation includes:

- SQLite header and complete WAL frame/generation checks when a legacy WAL is present.
- `integrity_check` and `foreign_key_check` through an isolated connection.
- Core EDMS tables and a supported `user_version` not newer than the application target.
- Rejection of header-only, truncated, corrupt, FK-invalid, mismatched-WAL, and future-schema inputs.

ZIP controls include entry/count/expanded-size limits, duplicate/path-traversal rejection, symlink rejection, and exclusive writes. Storage and scripts are extracted into a new operation directory rather than merged into live paths.

## Staged operation format

A pending operation is recorded in `<dataDir>/restore-pending.json`:

```json
{
  "formatVersion": 1,
  "operationId": "unique-operation-id",
  "createdAt": "ISO-8601 timestamp",
  "parts": ["database", "storage", "scripts", "config"],
  "stagingDir": "<dataDir>/restore-staging/<operationId>",
  "pendingDb": "<stagingDir>/database/edms.db",
  "configPath": "<stagingDir>/config/env"
}
```

`pendingDb` and `configPath` are `null` when those parts are not selected. An optional `${pendingDb}-wal` belongs to the same validated generation; SHM is transient. Existing or incomplete pending operations are rejected rather than overwritten.

An HTTP success response means **staged**, not applied. Restart EDMS so the boot hook can apply the operation while no Next/database connection is open.

## Boot application and recovery

The Electron boot hook validates manifest shape and path confinement, resolves the actual live DB filename, creates rollback copies, and records a durable journal. It applies one staged generation and removes the manifest/staging/journal only after complete success and verification.

An error or interrupted boot must recover the complete old generation before Next starts. If rollback itself fails, startup stops and all artifacts are retained for offline recovery. Cross-directory/filesystem replacement is not claimed to be atomically instantaneous; the journal is the recovery mechanism.

Packaged config is ignored before any operation on its path. Development config is accepted only from the exact confined staging file. A manifest cannot delete an arbitrary external path.

## Restore into a clean environment

1. Install the candidate build without opening it over production data.
2. Create an empty owner-only data directory and start once to create essential schema/bootstrap state.
3. Stage the backup with the administrative account and confirm restart.
4. Restart and verify journal completion, then log in with the restored credentials or the documented activation hand-off.
5. Compare table records, IDs, relationships, audit history, and every document/version file checksum.
6. Create a second backup and verify repeated startup before using the environment in production.

## Operational limitations

- Web/non-Electron deployment requires a process manager that performs the same offline journal contract; an HTTP response alone cannot swap a live SQLite file safely.
- Backup and restore limits must remain compatible. An oversized archive fails explicitly instead of being presented as a valid full backup.
- A test that starts a restore but never restarts or validates the resulting records is not a passed restore test.
- Physical scanner hardware, Windows ACL behavior, and publisher signing require their own evidence and are not implied by a successful ZIP round-trip.
