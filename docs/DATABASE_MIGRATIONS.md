# Database migrations

Canonical authorities are `src/db/schema.ts`, `src/lib/seed.ts`, and `src/lib/upgrade-engine.ts`. `PRAGMA user_version` is the compatibility marker; `data/app-version.json` records the last successfully initialized application/schema version. Do not edit either file to claim a migration succeeded.

## Version map

| Schema | Application context | Contents and compatibility rules |
|---|---|---|
| 0 | v1.0.0–v1.0.7 legacy installations | Unversioned historical schema. Use exact tag-derived fixtures rather than the older synthetic pre-auth fixture alone. |
| 1 | Base reconciliation | Core tables/indexes and authentication columns. Usernames are backfilled and case-insensitive collisions resolved deterministically before the unique index. |
| 2 | Document lifecycle | Soft-delete and document metadata columns/indexes. Existing IDs and file keys remain unchanged. |
| 3 | OCR metadata | Add `documents.ocr_text`, repair legacy literal timestamp values, and backfill `doc_type_id` when an exact type name matches. |
| 4 | Authentication hardening | Add server-side sessions with random ID, effective user, real actor, creation/expiry, and revocation. Legacy UID-only cookies are intentionally invalidated. |
| 5 | Processing reliability | Add durable `ocr_jobs` and persistent `documents_fts` with insert/update/delete triggers and derived-state backfills. OCR text and user records remain intact. |

The current target is exported as `TARGET_SCHEMA_VERSION`. `LATEST_SCHEMA_VERSION` in seeding takes the maximum of that constant and all local migrations. A database with a newer version is rejected before any write.

## Transaction protocol

`ensureSchema()` performs this sequence on the shared, configured libSQL connection:

1. Await required connection PRAGMAs and confirm foreign keys, WAL, busy timeout, and synchronous mode.
2. Read `user_version`, existing tables, and the recorded app version. Reject unsupported future schemas.
3. Run pre-migration integrity checks. If an upgrade is required, create a `VACUUM INTO` snapshot and validate it using an isolated connection. A missing/failed snapshot blocks migration.
4. Start `BEGIN IMMEDIATE`. Run every pending numbered migration plus idempotent additive object/column reconciliation in that one transaction.
5. Set the new `user_version`, run integrity and foreign-key checks on the migrated view, then `COMMIT`.
6. On any error, issue `ROLLBACK`. Never copy a snapshot over an open database connection or print a false restoration success message.
7. Reapply/verify connection settings and write `app-version.json` atomically only after success.

`CREATE TABLE IF NOT EXISTS`, additive column checks, index creation, username reconciliation, document-type backfill, and derived OCR backfills are safe to repeat. Numbered migrations run only when their version is pending. No record may be deleted merely to satisfy a new constraint.

## OCR jobs

`ocr_jobs(document_id, storage_key)` is unique per exact content payload. Status is `pending`, `running`, `done`, or `failed`; attempts, lease owner/expiry, last error, and timestamps make retries and restart recovery inspectable. A document's current storage key must match before OCR output is applied. Deleting a document cascades to its jobs.

When a new file/version is stored, derived OCR fields are reset and the corresponding job is enqueued. A failed job is retryable with bounded attempts; an expired running lease can be recovered by another worker. A stale worker must not overwrite text from a newer payload.

## Persistent FTS5

`documents_fts` is an external-content FTS5 table over `documents(id)`. Its triggers keep title, description, `content_text`, and `ocr_text` synchronized on insert, relevant update, and delete. Migration 5 backfills existing rows; it does not modify document text.

Queries still apply the caller's department/confidentiality/deletion filters. FTS content is derived and may be rebuilt after a verified migration, but it must never become an authorization cache or expose deleted/other-department rows. Search benchmarks must compare authorized result IDs, not only latency.

## Session migration

Schema 4 does not copy or preserve legacy UID-only cookies because they have no server-side expiry/revocation record. Users log in again with their existing password. Password hashes are unchanged except for accounts with no password or accounts still using the historical shared first-login password; those receive unique one-time credentials in `bootstrap-credentials.json`.

Password change/reset and deactivation revoke the relevant sessions. Impersonation changes the effective user while retaining the real administrator in `actor_id` for authorization and audit context.

## Required verification

The database compatibility workflow must prove:

- Fresh bootstrap with one essential department/admin, no demo documents, and successful unique activation.
- Exact v1.0.0, v1.0.6, v1.0.7, and current v1.1.0 fixtures plus all supported historical tag schemas.
- Pre/post row and relationship comparison, including password hashes where unchanged, file checksums, audit logs, approvals, tags, versions, and settings.
- Nonempty WAL preservation, failed migration at every step, repeated boot, future-schema refusal, and rollback to a known-good offline generation.
- Valid backup restoration into a clean environment and rejection of corrupt, truncated, FK-invalid, or future databases.
- Fresh-versus-upgraded parity of `sqlite_master`, `table_info`, `foreign_key_list`, and `index_list`.

An unrun fixture or check is **unverified**, not passed. A failed compatibility gate blocks publication.
