# EDMS Archive architecture

This document describes the implementation at baseline commit `c26e1ec`. It intentionally shows unsafe current flows where they exist; it is not an aspirational design. Update the diagrams and status notes with each verified remediation.

## System context

```mermaid
flowchart LR
  Operator[Arabic / English operator]
  Browser[Web browser]
  Win[Electron Windows x64 shell]
  Next[Next.js 16 Node server]
  DB[(libSQL / SQLite WAL)]
  Files[(Local document / thumbnail storage)]
  OCR[Tesseract Arabic / English]
  WIA[Windows WIA via PowerShell]
  GH[GitHub Releases / Actions]
  Operator --> Browser --> Next
  Operator --> Win
  Win -->|spawns and loads loopback HTTP| Next
  Next --> DB
  Next --> Files
  Next --> OCR
  Next --> WIA
  Win -->|update metadata / manual download| GH
```

The supported deployment is one Next Node process and one local SQLite database. The Electron shell embeds the standalone server; it is not a separate backend service. No microservices or ORM replacement are justified by the audit.

## Application components

```mermaid
flowchart TB
  subgraph App[Next App Router]
    Pages[Server pages and layouts]
    Routes[27 API route files / 38 handlers]
    Actions[28 server actions]
    Proxy[proxy.ts signed-cookie page gate]
    Instrument[instrumentation.ts bootstrap]
  end
  subgraph Client[React 19 client]
    Shell[Shell / navigation / language / theme]
    Documents[Explorer / viewer / upload / versions]
    Scan[Scanner / camera / barcode]
    Admin[Users / departments / settings / reports]
  end
  subgraph Services[Shared server libraries]
    Auth[session / password / permissions / server]
    Doc[document create / detail / versions / storage]
    Search[FTS / advanced search / reports]
    Jobs[OCR / thumbnails / PDF / WIA]
    Upgrade[schema seed / upgrade / backup maintenance]
  end
  Pages --> Services
  Routes --> Services
  Actions --> Services
  Client --> Pages
  Client --> Routes
  Client --> Actions
  Proxy --> Auth
  Instrument --> Upgrade
  Services --> Drizzle[(Drizzle schema and migrations)]
```

Server/client boundaries are mostly colocated by feature rather than by a formal module interface. Shared visibility, validation, runtime-path, transaction, and audit helpers need to become the canonical boundaries rather than duplicating policy across pages and handlers.

## Baseline authentication and authorization flow

```mermaid
sequenceDiagram
  participant V as Visitor
  participant L as Login page / action
  participant U as users table
  participant C as Signed edms_uid cookie
  participant P as proxy / getCurrentUser
  participant D as Document / admin route
  V->>L: Open /login
  L->>U: Read public account directory
  L->>V: usernames, roles, forced-change state
  V->>L: username + password (+ optional new password)
  L->>U: Verify scrypt hash / replace default password
  L->>C: HMAC-SHA256(uid), browser maxAge 30 days
  V->>P: Request with cookie
  P->>P: Verify HMAC only in proxy
  P->>U: getCurrentUser checks row exists and active
  P->>D: Route repeats permission and visibility checks
  D->>V: Authorized result
```

There is no server-side session record, expiration, or revocation in this baseline. Admin impersonation replaces the UID and loses the real actor in subsequent audit entries. The target design must add revocable sessions and actor/effective-user identity without silently preserving the insecure UID-only model.

## Document upload and retrieval lifecycle

```mermaid
sequenceDiagram
  participant C as Client upload / scan / CSV
  participant R as API route or server action
  participant V as Validation / RBAC
  participant F as Filesystem storage
  participant T as SQLite transaction
  participant O as OCR / FTS
  C->>R: File bytes + metadata
  R->>V: User active, role, department, folder, ext/size
  V->>V: Initial upload also checks magic bytes and sanitizes SVG
  R->>F: writeKey(random date-partitioned key)
  R->>T: document + version 1 + tags + audit
  R-->>O: upload path starts asynchronous OCR
  C->>R: GET document / file / Range
  R->>T: Load document and check role/department/confidentiality
  R->>F: Stream original or byte range with no-store
  R->>T: Audit selected view/download requests
```

Version upload does not currently reuse all initial-upload checks, and scan/CSV/new-version/restored-version OCR behavior is inconsistent. Those are implementation defects, not intentional boundaries.

## OCR and scanning pipeline

```mermaid
flowchart LR
  subgraph Inputs
    Upload[Uploaded image / PDF / other]
    Camera[Camera capture + ZXing barcode]
    Hardware[WIA single / multi-page]
    Simulation[Generated sample page]
  end
  Camera --> Pages[Client page manager]
  Hardware --> Pages
  Simulation --> Pages
  Pages -->|single image or generated PDF| Deposit[saveScannedDocument]
  Upload --> Text[extractDocumentText]
  Deposit --> Text
  Text --> PDFText[PDF text extraction]
  PDFText -->|little / no text| Tess[Tesseract invocation]
  Text -->|non-PDF| Tess
  Tess --> Sharp[Sharp preprocessing for raster only]
  Tess --> State[ocr_text / content_text / ocr_processed]
  State --> FTS[Temporary FTS5 rebuilt for searches]
```

Tesseract is invoked directly on non-raster formats in the baseline, so scanned-PDF behavior requires runtime correction and verification. OCR resume selects only `document.upload` audit events; it is not a durable queue.

## Database relationships

```mermaid
erDiagram
  DEPARTMENTS ||--o{ USERS : contains
  DEPARTMENTS ||--o{ FOLDERS : groups
  DEPARTMENTS ||--o{ DOCUMENTS : scopes
  DEPARTMENTS ||--o{ DOCUMENT_TEMPLATES : defaults
  FOLDERS ||--o{ DOCUMENTS : organizes
  DOC_TYPES ||--o{ DOCUMENTS : classifies
  USERS ||--o{ DOCUMENTS : uploads
  USERS ||--o{ DOCUMENT_VERSIONS : uploads
  DOCUMENTS ||--o{ DOCUMENT_VERSIONS : histories
  DOCUMENTS ||--o{ DOCUMENT_TAGS : links
  TAGS ||--o{ DOCUMENT_TAGS : links
  USERS ||--o{ AUDIT_LOGS : acts
  DOCUMENTS ||--o{ APPROVAL_REQUESTS : requires
  USERS ||--o{ APPROVAL_REQUESTS : requests
  USERS ||--o{ APPROVAL_REQUESTS : assigned
  USERS ||--o{ NOTIFICATIONS : receives
  DOCUMENTS ||--o{ NOTIFICATIONS : references
  DOCUMENTS ||--o{ SIGNATURES : has
  USERS ||--o{ SIGNATURES : draws
  USERS ||--o{ DOCUMENT_TEMPLATES : creates
  FOLDERS ||--o{ DOCUMENT_TEMPLATES : defaults
```

`folders.parent_id` is present without a self-FK in the Drizzle schema. `document_versions(document_id, version)` is indexed but not unique. Runtime DDL and Drizzle definitions have parity drift. No server-side session or durable OCR/storage-deletion table exists at baseline.

## Backup and restore lifecycle

```mermaid
sequenceDiagram
  participant A as Admin
  participant B as Backup / restore API
  participant Q as Shared SQLite connection
  participant S as Storage / scripts / config
  participant E as Electron next boot
  A->>B: GET backup
  B->>Q: Try VACUUM INTO temp DB
  alt snapshot failed
    B->>Q: Try checkpoint, ignore outcome
    B->>S: Walk live data / DB files
  else snapshot succeeded
    B->>S: Stream clean DB + storage + scripts + optional config
  end
  B-->>A: ZIP + manifest
  A->>B: POST restore (inspect, then upload again to apply)
  B->>Q: Best-effort pre-restore snapshot
  B->>S: Immediately overwrite selected storage / scripts
  B->>Q: Stage pending DB; currently delete live WAL / SHM
  B-->>A: restart required
  E->>Q: Copy pending DB over live DB before spawning Next
  E->>S: Optionally copy / delete config path
```

This diagram deliberately exposes the non-atomic and unsafe paths. The corrected architecture must use mandatory verified snapshots, isolated validation, one staged generation, and boot-controlled journaled apply/rollback. It must not claim cross-filesystem atomicity that SQLite and NTFS cannot provide.

## Electron application lifecycle

```mermaid
stateDiagram-v2
  [*] --> SingleInstance
  SingleInstance --> Handover: lock denied
  SingleInstance --> UserData: lock acquired
  Handover --> [*]
  UserData --> PendingRestore: create data / storage / scripts
  PendingRestore --> Snapshot: apply pending DB / config
  Snapshot --> Spawn: raw pre-upgrade snapshot
  Spawn --> Wait: ELECTRON_RUN_AS_NODE standalone server
  Wait --> Window: any HTTP response on selected port
  Wait --> Rollback: timeout / child exit / request error
  Rollback --> Failed: copy snapshot while child cleanup is not yet awaited
  Window --> Ready: did-finish-load
  Ready --> UpdateCheck: notify-only GitHub updater
  Ready --> Closing: user closes window
  Closing --> Checkpoint: clear session cookie, POST health checkpoint
  Checkpoint --> Quit: kill child without awaiting exit
```

Context isolation and disabled Node integration are enabled. The preload still exposes remembered-secret decryption and window controls. Loopback identity, sandbox override, checkpoint outcome, and process-exit handling are release-relevant boundaries.

## CI/CD and release pipeline

```mermaid
flowchart LR
  Push[Push main / PR / dispatch] --> CI[CI workflow]
  CI --> LT[Ubuntu install / typecheck / src ESLint / Vitest]
  CI --> Sec[Secret scan + production-only npm audit]
  LT --> Build[Ubuntu Next build]
  Sec --> Build
  Tag[Any v* tag] --> Rel[Release workflow]
  Rel --> RT[Ubuntu install / typecheck / src ESLint / Vitest]
  RT --> Win[Windows install / native rebuild / mutable OCR tools]
  Win --> Pack[NSIS + latest.yml + SHA256SUMS]
  Pack --> Smoke[win-unpacked health + page load]
  Smoke --> Diag[non-gating renderer A/B diagnostic]
  Diag --> Upgrade[v1.0.0 install / file fingerprint / candidate boot]
  Upgrade --> Publish[softprops GitHub Release]
```

CI and release duplicate different validation subsets. The baseline security job failed and its build was skipped, while release could still publish independently. There are no dedicated database compatibility, browser E2E, performance, SBOM, CodeQL, dependency-review, or retained diagnostic-artifact workflows. Actions and several tools use mutable tags/versions.

## Target module boundaries

The remediation preserves Next.js, React, SQLite/libSQL, Drizzle, Electron, and existing user workflows. It introduces no microservices. The target boundaries are:

1. **Identity:** unique bootstrap credential store, server-side sessions, authentication actions, actor/effective-user audit context, and page/API permission guards.
2. **Document application service:** shared upload validation, live-document visibility, version metadata, transaction/audit behavior, and storage-deletion jobs.
3. **Data lifecycle:** one runtime-path resolver, canonical schema migrations, verified online snapshots, isolated restore validation, and offline restore journal.
4. **Processing:** durable OCR jobs keyed to content versions, bounded rasterization/Tesseract concurrency, and transactionally synchronized FTS.
5. **Desktop adapter:** exact-origin loopback authentication, minimal preload, atomic secret persistence, authenticated health/shutdown, and process-aware upgrades.
6. **Delivery:** reusable cloud validation, independent security/database/performance/browser/Windows workflows, pinned tools, and a single release gate.

Every performance change requires a same-workload GitHub-hosted baseline and candidate measurement. Confidentiality and authorization correctness take precedence over caching or query optimization.
