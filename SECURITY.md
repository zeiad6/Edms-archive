# Security policy

EDMS Archive handles confidential documents, credentials, approvals, audit history, and desktop privileges. Data integrity and backward-compatible security fixes take precedence over release speed.

## Supported versions

Security fixes are developed against `main` and the active modernization branch. The latest published version is not automatically considered verified against new advisories; consult the current GitHub Actions security run and release notes rather than historical audit documents.

The current `docs/SECURITY_AUDIT.md` records the baseline findings and remediation requirements. `SECURITY_CHECK.md` is a historical v1.0.1 report and is not current assurance.

## Reporting a vulnerability

Do not open a public issue containing exploit details, secrets, personal data, or confidential documents. Contact the maintainer through the repository owner's listed contact channel or GitHub private vulnerability reporting if enabled.

Include:

- Affected release/commit and deployment type (web or Electron).
- Reproduction steps and expected/actual security impact without real secrets or production data.
- Relevant sanitized logs, request shapes, and environment details.
- Any proposed mitigation and compatibility concerns.

The maintainer should acknowledge triage, assess severity/reachability, develop a fix with regression tests, coordinate disclosure, and publish only after the mandatory cloud security and compatibility gates pass. Do not run credential attacks, destructive payloads, or denial-of-service tests against production systems.

## Current security model

- scrypt password hashes with unique salts and timing-safe verification.
- Unique one-time bootstrap credentials stored owner-only; no public account directory or shared default password.
- HMAC-signed random session IDs backed by server-side expiry/revocation and active-user checks. Password reset/change and deactivation revoke sessions; impersonation retains the real actor.
- Department/role/confidentiality enforcement on server routes and document visibility, with active-account checks.
- Local filesystem documents served through authorized streaming routes, file signature/SVG validation, traversal/ZIP limits, and active-content download restrictions.
- Electron context isolation, disabled Node integration, packaged sandbox, exact-origin loopback token, main-frame IPC validation, restricted external HTTPS destinations, and username-only remembered storage.
- `AUTH_SECRET` persisted per installation and not regenerated during ordinary upgrades.

Security behavior must be verified by tests; comments and documentation alone are not evidence.

## CI and supply chain

The security workflow runs production/full-tree npm audits, history/current-tree secret scanning with SARIF, CodeQL for JavaScript/Actions, PR dependency review, SBOM generation, and license policy checks. Actions and external tools/models are pinned; release artifacts include SHA-256 sums and build provenance.

Never expose actual secrets in logs, SARIF/artifacts, screenshots, SBOMs, release notes, or issue reports. Secret scans do not perform remote verification of discovered credentials. A clean scan is not proof that every dependency or workflow is safe.

Stable releases require Authenticode signing and expected publisher thumbprint verification. Checksums alone do not establish publisher identity. If signing is unavailable, publication remains blocked rather than presenting an unsigned installer as verified.

## Data safety

Migrations require verified snapshots and integrity/FK checks, transactional DDL/data changes, and exact legacy-fixture compatibility evidence. Live WAL/SHM files are never deleted by an HTTP handler. Restores use staged validation and an offline recovery journal rather than copying over an open SQLite connection.

See `docs/UPGRADE_COMPATIBILITY.md`, `docs/BACKUP_AND_RESTORE.md`, and `docs/DATABASE_MIGRATIONS.md` for the operational protocol and any unverified paths.

## Dependency risk acceptance

No `npm audit fix --force` or hidden production-only exemption is permitted for shipped desktop/build tooling. Any intentionally retained advisory needs affected path, reachability, compensating control, owner, and review/expiry date. NSIS-unused optional packaging paths must not be confused with runtime dependencies, but they are still inventoried and reported rather than deleted from the audit.
