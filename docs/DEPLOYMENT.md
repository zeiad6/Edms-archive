# Deployment

EDMS Archive supports a single-process Next.js deployment with local SQLite/filesystem storage and an Electron Windows x64 wrapper. Do not run replicas against the same database file and do not replace SQLite/Drizzle as part of routine deployment.

## Requirements

- Node.js 24.15.0 or newer for build/test/development (`.nvmrc` is authoritative).
- One Node.js process and one writable local database/storage location.
- GitHub-hosted Ubuntu for CI/security/database/browser checks and Windows for packaging/installation tests.
- Tesseract with Arabic and English models for OCR. Packaged Windows builds use a pinned, checksum-verified runtime and models.

The owner is not required to install dependencies or run builds/tests on a personal computer. Use GitHub Actions artifacts for build and release evidence.

## Environment variables

| Variable | Required behavior |
|---|---|
| `AUTH_SECRET` | Required for web production, at least 32 characters and unique per installation. Electron persists it in userData and reuses it across ordinary upgrades. Never print or bundle it. |
| `DATABASE_URL` | Local `file:` URL. It has precedence over `EDMS_DATA_DIR`, and backup/restore must resolve the same file. |
| `EDMS_DATA_DIR` | Default data root when `DATABASE_URL` is absent. Electron sets it to userData/data. |
| `EDMS_STORAGE_DIR` | Document/thumbnail root. Electron sets it to userData/storage. |
| `EDMS_SCRIPTS_DIR` | Writable scan-script root. Electron sets it to userData/scripts. |
| `NEXT_PUBLIC_APP_URL` | Actual HTTPS deployment origin; do not use localhost in web production. |
| `EDMS_LOOPBACK_TOKEN` | Random per-boot credential set only for the Electron Next child. Requests are accepted only when the EDMS webContents supplies the matching header. Do not log or place it in URLs. |
| `TESSERACT_PATH` / `TESSERACT_SRC` | Optional engine override. Packaged builds receive the bundled path explicitly. |
| `TESSDATA_PREFIX` | Arabic/English model directory when using an external engine. |
| `NEXT_PUBLIC_DONATE_URL` | Optional exact HTTPS donation destination permitted by the desktop external-link policy. |
| `EDMS_SEED_DEMO_DATA` | Demo fixtures only when exactly `true` outside production. Leave unset in production. |
| `ALLOWED_DEV_ORIGINS` | Optional comma-separated development origins. Never use it to bypass authentication. |

`EDMS_SEED_CHECK=1` and `EDMS_SEED_CHECK_CLEANUP=1` are test-only switches for an isolated temporary database. Never run the seed check against a production database.

## Web production

1. Build with `npm ci --include=optional` and `npm run build` on a GitHub-hosted runner.
2. Set production secrets and writable paths, then start exactly one process with `npm start`.
3. Terminate TLS at a reverse proxy that overwrites forwarding headers and enforces request/body/time limits. Use the actual `NEXT_PUBLIC_APP_URL` and production `Secure` cookies.
4. Do not expose Tesseract, PowerShell, SQLite, storage, or the user-data directory directly to clients.
5. Keep backups and pending restore files outside public/static serving and outside release artifacts.

In-memory login throttling and temporary process-local state intentionally assume one Node process. Multi-replica deployment needs a separately designed shared limiter, locking, job ownership, and database model; it is not a supported configuration.

## Desktop packaging

`desktop-windows.yml` rebuilds native modules, installs pinned Tesseract, verifies immutable OCR inputs, packages NSIS, records provenance/checksums, and runs candidate tests without publishing. Stable release additionally requires:

- `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD` Actions secrets for Authenticode signing.
- `WINDOWS_CERTIFICATE_THUMBPRINT` repository variable for publisher verification.
- Successful CI, security, migration, performance, and Windows candidate workflows.

Unsigned candidates may be used for CI diagnosis but are not described as publisher-verified stable releases.

## Backup and upgrades

Use `docs/BACKUP_AND_RESTORE.md` and `docs/UPGRADE_GUIDE.md`. Never copy a live DB without a verified snapshot, delete live WAL/SHM in an HTTP handler, or regenerate `AUTH_SECRET` during ordinary upgrades.

Web deployment needs a process manager that can apply the same confined pending-restore journal while the Next process is stopped. An HTTP response must never be treated as a completed database replacement.

## Troubleshooting evidence

Retain runner job links, build manifests, test results, sanitized logs/screenshots, SBOM, provenance, and SHA-256 sums. Do not upload bootstrap credentials, session cookies, `AUTH_SECRET`, remembered credentials, production documents, or raw secret-scan output as artifacts.
