# Contributing to EDMS Archive

Preserve existing user workflows, Arabic RTL and English LTR support, the Electron application, and backward-compatible data upgrades. Prioritize data integrity, security, and verified reliability over cosmetic changes or bulk modernization.

## Engineering workflow

1. Read `AGENTS.md`, the phase-zero documents, and the version-matched Next.js guidance before editing.
2. Discuss substantial architecture, migration, dependency-major, or workflow changes in an issue first.
3. Create a focused branch such as `engineering/<change>`. Do not force-push or rewrite release history.
4. Keep one logical change per commit with a meaningful `area: imperative summary` subject. Record why the change is needed and any compatibility impact.
5. Follow existing TypeScript strict mode, Next.js async APIs, component structure, permission helpers, and error handling. Do not weaken tests, CSP, sandboxing, or type checks to obtain green CI.
6. Add or update real tests for changed behavior. Test production actions/routes rather than copied helpers. Keep unit, integration, browser, desktop, and hardware claims distinct.
7. Update documentation and architecture diagrams when behavior, configuration, schema, workflows, or user-visible output changes.
8. Open a pull request and wait for every required GitHub-hosted check and independent review. The default branch currently has no repository protection rules; this does not permit self-approval of unverified work.

The modernization branch `engineering/enterprise-modernization` and its draft PR are the integration point for the current enterprise series.

## Cloud-only validation

Do not require the owner to install dependencies or run builds/tests locally. Pull Request CI, security, migration, browser, performance, and Windows jobs provide the authoritative results and artifacts. Use `ci.yml`'s branch-scoped hosted lockfile job for reviewed manifest changes instead of generating a lockfile on a personal machine.

Never use `npm audit fix --force`, mutable action tags, unverified binaries, or untested installers. Pin third-party actions to reviewed SHAs and external runtime/model inputs to immutable versions plus checksums.

## Data and authentication rules

- Preserve IDs, relationships, documents, metadata, audit history, settings, and completed password hashes.
- Keep migrations transactional and idempotent where appropriate. Require verified pre-migration snapshots and integrity/FK checks.
- Never copy a snapshot over an open SQLite connection or delete live WAL/SHM during an API request.
- Do not inject demo users/documents into production, publish shared credentials, expose account directories, log secrets, or regenerate `AUTH_SECRET` during ordinary upgrades.
- Preserve application/install identifiers and user-data locations. Any security-driven activation/session change needs explicit documentation and migration tests.

## Security and privacy

Report suspected vulnerabilities privately using `SECURITY.md`; do not open a public exploit issue. Never commit credentials, production documents, session cookies, bootstrap files, private keys, or raw secret-scan output. Review workflows for fork-secret exposure, `pull_request_target`, excessive token permissions, mutable tools, and unsafe artifacts.

## UI and accessibility

Keep useful controls functional and the enterprise visual language consistent. Add persistent labels, keyboard/focus support, correct names/states, accessible contrast, loading/error/empty/success states, and responsive RTL/LTR layouts. Verify actual cloud screenshots rather than inventing them or using mock functionality.

## Performance

Measure before optimizing. Retain the question, fixture, commit, environment, warmups, repetitions, raw samples, spread, and memory method. Never trade authorization correctness or data freshness for a faster query/cache.

## Releases

Only the release workflow publishes. It requires exact version metadata, all mandatory gates, SBOM, provenance, checksums, verified Windows installation/upgrades, and the configured Authenticode publisher. Release notes must list only implemented and verified changes plus remaining limitations.
