# CHANGELOG — EDMS Archive (أرشيف EDMS)

The format follows [Keep a Changelog](https://keepachangelog.com/) and versions follow [Semantic Versioning](https://semver.org/). Official releases are published at <https://github.com/zeiad6/Edms-archive/releases>.

---

## [Unreleased] — Enterprise reliability and security series

Backward-compatible architectural, security, reliability, UI, and cloud-engineering work. These changes are being verified in the draft pull request and must not be treated as a published release until the complete release gate passes.

### Authentication and authorization

- Replaced the shared published bootstrap password with unique per-account one-time credentials stored owner-only. Removed the public account/role/forced-change directory and rejected reuse of the historical shared password.
- Added database-backed sessions with random IDs, expiry, revocation, effective user, and real actor for audited impersonation. Password change/reset and deactivation revoke sessions; legacy UID-only cookies are intentionally invalidated.
- Preserved completed password hashes. Only NULL-password accounts and accounts still using the historical shared first-login password receive new activation entries.
- Prevented last-admin removal, unsafe hard deletion, inactive-account reactivation through unrelated edits, and unauthorized success notifications.

### Database and backup integrity

- Unified pending migrations in one transaction with pre/post integrity and foreign-key checks, additive reconciliation, future-schema refusal, and no open-connection file rollback.
- Required independently validated `VACUUM INTO` snapshots instead of raw or best-effort live DB/WAL copies.
- Replaced live WAL deletion and header-only restore acceptance with isolated SQLite/WAL/schema validation and non-destructive operation staging.
- Added a confined Electron restore journal with rollback generations, crash recovery, custom database filenames, resumable cleanup, and authenticated health before cleanup.
- Schema v4 adds server-side sessions; schema v5 adds durable OCR jobs and persistent FTS5 triggers.

### Documents, OCR, and search

- Reused magic-byte/SVG validation for initial and replacement uploads, using a real DOM sanitizer instead of regex parsing.
- Fixed version replacement/restoration metadata, OCR reset, thumbnails, soft-delete access, approval transactions, CSV atomicity, ZIP finalization/naming, and durable deletion-retry records.
- Added durable OCR work keyed by exact document content and persistent FTS5 instead of rebuilding a temporary index on every query.
- Added real pagination/total counts and scoped visibility work for documents, approvals, audit, analytics, reports, and advanced search.

### Electron and native runtime

- Added per-boot loopback authentication, exact health identity/origin/IPC checks, packaged sandbox enforcement, and restricted external destinations.
- Removed general renderer password decryption. Remembered storage is username-only with canonical atomic migration and verified legacy-password removal.
- Preserved `AUTH_SECRET` across ordinary upgrades, made secret creation atomic, and bounded child shutdown/checkpoint handling.
- Added crash-journaled restore recovery and exact developer-link allowlists.

### UI and accessibility

- Fixed destructive trash confirmation scope, disabled-user state, reports totals, search races/highlighting, selection scope, quick-preview accessibility, grids, and locale formatting.
- Added server-authoritative language initialization, system-theme following, keyboard/focus improvements, error/empty states, and indexed hot paths.
- Continued scanner/upload/PDF lifecycle, cancellation, accessibility, and failure-state corrections with hosted browser evidence.
- Added ranged full-document viewing, bounded rendering, page thumbnails/search, rotation/fit/print behavior, modal keyboard/focus handling, and print-media regression coverage.
- Added DPR-correct drawn, typed, and uploaded signatures with document-scoped authorization, image-byte checks, save-state protection, idempotent retries, and English/Arabic labels.
- Made scanner simulation provenance explicit and required separate confirmation before test pages can be deposited.

### Dependencies and cloud engineering

- Updated Next.js, DOMPurify, Zod, Mermaid, Electron, Sharp, Vitest, PostCSS, and narrowly scoped transitive dependencies without `npm audit fix --force`.
- Removed unused runtime/tooling dependencies and added only the required browser, coverage, SBOM/license, and PDF-rasterization tooling.
- Added reusable CI, security, database, browser E2E, performance, Windows candidate, and signed-release workflows with pinned actions/tools/OCR inputs and retained artifacts.
- Added SBOM/license checks, CodeQL, dependency review, secret scanning, coverage, benchmarks, and hosted lockfile regeneration.
- Disabled dependency lifecycle scripts during frozen CI installs, confined report paths and their symlink targets to the repository, and added CI utility security tests.

### Documentation

- Added engineering/security/architecture/test/upgrade/roadmap reports, bilingual operational guidance, migration and backup protocols, contribution rules, and current security policy.
- Restored the authentic v1.0.7 history below instead of duplicating v1.1.0 features under the older version.
- Verification status and remaining limitations are recorded in `docs/SECURITY_AUDIT.md`; no unsupported zero-data-loss or physical-hardware claim is made.

---

## [1.1.0] — 2026-11-18 · ZeidexSoft

This published release introduced the Safe Upgrade Engine, security hardening, FTS5 Spotlight search, and a streaming PDF viewer. The Windows installer, blockmap, `latest.yml`, and SHA-256 sums are present in the GitHub release. Historical workflow metadata available at audit time does not independently substantiate every zero-data-loss or complete compatibility claim, so those claims are revalidated by the Unreleased series rather than repeated as fact.

- Added pre-upgrade snapshots and sequential schema migrations.
- Added document-creation transactions, resumable upload OCR, connection PRAGMA centralization, and WAL checkpoint handling.
- Added backup streaming, restore archive limits, upload magic-byte/SVG controls, RBAC hardening, and Electron secure-store improvements.
- Added FTS5 Spotlight search, PDF range streaming and viewer controls, document table/card views, quick preview, filtered CSV export, and upload progress.
- Published `EDMS-Archive-1.1.0-Setup-x64.exe` and update metadata. See the release page for assets and the modernization audit for remaining evidence limitations.

---

## [1.0.7] — 2026-10-23 · ZeidexSoft

تحصينات أمنية استباقية ومزايا واجهة جديدة، من دون أي تغيير في بنية قاعدة البيانات —
الترقية من أي إصدار سابق (1.0.0 حتى 1.0.6) آمنة مباشرة ببياناتها كاملة.

### 🔐 الأمان

- **فرض قيود المفاتيح الأجنبية (Foreign Keys) على SQLite** — `PRAGMA foreign_keys = ON` عند فتح الاتصال (`src/db/index.ts`). SQLite تُطفئها افتراضياً، فكانت مراجع المستندات والمرفقات بلا تحقق كامل. أي فشل في التمكين يُسجَّل ولا يُسقط الإقلاع.
- **حدّ ضد التخمين (Brute-force) مربوط بالحساب + IP** — مفتاح التقييد أصبح `<الحساب>:<IP العميل>` عبر دالة `loginThrottleKey` الجديدة، مع قراءة IP من `x-forwarded-for` / `x-real-ip` (`src/lib/login-throttle.ts`, `src/actions/auth.ts`). يُعزل من يرشّ أسماء مستخدمين من IP واحد لكل حساب، ويحتوى الحساب المهاجَم من IP دوّار لكل مصدر.
- **كوكي الجلسة `Secure` في الإنتاج** — `secure` في `SESSION_COOKIE_OPTIONS` = `(NODE_ENV === 'production')` (`src/lib/session.ts`). التطوير على HTTP المحلي يبقى عاملاً، والإنتاج فوق HTTPS يستقبل كوكي مؤمّناً فقط.
- **تحقق صيغة التوقيع الإلكتروني** — مسار `/api/signatures` يرفض أي Data URL ليس صورة base64 صالحة (PNG/JPEG/WebP) (`src/app/api/signatures/route.ts`).
- **رفع إصدار المستند (Version Upload)** — الامتداد إلزامي (لا ملفات بلا امتداد)، وMIME يُشتق من الامتداد على الخادم بدل الوثوق بـ `file.type` من العميل (`src/app/api/documents/[id]/versions/route.ts`).
- **حد أقصى لحجم النسخة الاحتياطية في الاستعادة = 500 ميجابايت** (`src/app/api/restore/route.ts`).
- **حماية مسارات المسح الضوئي على غير ويندوز** — `/api/scan` و`/api/scan/hardware` تردّ 503 فوراً على Linux/macOS بدل محاولة إطلاق `powershell.exe` (`src/app/api/scan/route.ts`, `src/app/api/scan/hardware/route.ts`).
- **خدمة ترقيم موحّدة (`clampPagination`)** — استُخرجت من مسار البحث المتقدم إلى `src/lib/services/pagination.ts` مع مجموعة اختبارات، وأصبح البحث المتقدم يستخدمها بدل التحقق المضمّن — حماية موثّقة من DoS عبر `pageSize` سالب أو ضخم.

### ✨ المزايا والواجهة

- **بطاقة أفعال سريعة للمستند** (`DocumentQuickActions`) في الشريط الجانبي لصفحة تفاصيل المستند: رمز QR عبر `@zxing/library`، نسخ البيانات التعريفية، مشاركة، وطباعة (`src/components/documents/document-quick-actions.tsx`).
- **تصفية سريعة وبحث لحظي في صفحة المستندات** — رقائق تصفية بحسب الحالة (سارية / قيد المراجعة / مؤرشفة / مسودة / سرية) مع عدّادات مباشرة، وبحث نصي فوري في العميل دون رحلة خادم (`src/components/documents-page-client.tsx`).
- **زر «البحث الذكي» ⌘K في لوحة القيادة** يفتح لوحة الأوامر مباشرة (`src/components/dashboard/dashboard-hero.tsx`).
- **`StatCard` يدعم `href`** ليتحوّل إلى رابط سريع، مع حركة hover محسّنة (`src/components/ui/index.tsx`).

### 🏷️ الهوية ومعلومات المطور (ZeidexSoft)

- تحديث هوية المطور في كل مواضع الإسناد إلى **ZeidexSoft**: شاشة الدخول، القائمة الجانبية، بطاقة «حول البرنامج» في الإعدادات، حقل `author` في `package.json` الذي يظهر في خصائص التطبيق والمثبّت، وبذرة حساب المدير في التثبيت الجديد.
- رابط المطور الرسمي: `https://zeidexlink.zeidexsoft.com/zeidex` — يُقرأ من مصدر واحد (`src/components/brand-marks.tsx`) بما يشمل استبدال الرابط القديم `zeidex.netlify.app` في الواجهة و`README`.
- **رابط مستودع GitHub للمشروع** (`https://github.com/zeiad6/Edms-archive`) في شاشة الدخول، القائمة الجانبية، وبطاقة «حول البرنامج».
- **زر «تبرّع لدعم المشروع» ❤️** في مواضع الثلاثة أعلاه. يفتح صفحة دفع مستضافة (Stripe Payment Link أو PayPal) تُقرأ من متغير البيئة `NEXT_PUBLIC_DONATE_URL`؛ عند غيابه يُستخدم رابط صفحة المطور. **لا تُكتب أي بيانات بنكية أو مفاتيح داخل الكود مطلقاً** — الدفع يُستقبل على صفحة مستضافة آمنة خارج التطبيق وتقبل Mastercard.
- ظهور الإصدار في الإعدادات: `EDMS 1.0.7 (ZeidexSoft)`.

### 🗄️ قاعدة البيانات والتوافقية

- **لا تغيير في المخطط (Schema)** — مخطط Drizzle (`src/db/schema.ts`) لم يُلمس؛ **لا حاجة لأي إزحة Drizzle (Migration) في هذا الإصدار**.
- التغيير الوحيد على طبقة الاتصال هو تمكين `PRAGMA foreign_keys` — إعداد ديناميكي وقت التشغيل لا يعيد بناء أي جدول ولا يمسّ البيانات القائمة.
- **اختبار الأمان عند الترقية (`upgrade-safety`)** يشغّل الإصدار الجديد على قاعدة بيانات موجودة ويشترط ألا يتغيّر أي صف أو ملف — وهو إلزام نشر نافذ في سير العمل.
- الترقية من 1.0.0 حتى 1.0.6: شغّل المثبّت الجديد مباشرة؛ بيانات `%APPDATA%` (القاعدة، المستندات، الحسابات وكلمات المرور) تبقى كما هي.

---

## [1.0.6] — 2026-10-03

تحديث أمني وإصلاحات للإصدار 1.0.0، متضمناً كل تغييرات 1.0.1 التي لم تُنشر كإصدار مستقل. التفصيل الكامل في صفحة [إصدار v1.0.6](https://github.com/zeiad6/Edms-archive/releases/tag/v1.0.6). أبرز الفقرات:

- إغلاق ثغرة تجاوز إلزام تغيير كلمة المرور عبر «تبديل المستخدم»، وصلاحية استعادة إصدار مستند، وصلاحيات القسم/المجلد في حفظ المستندات الممسوحة، وحذف الملفات فعلياً في القرص في الحذف النهائي، ورفض الروابط الرمزية (symlinks) في الاستعادة، وعزل الروابط الخارجية عن نافذة التطبيق، وإخفاء المسارات الداخلية في رسائل الأخطاء.
- ترقيات الحزم: `next 16.3.7` (ثغرة RCE)، `sharp`، `nanoid`، `adm-zip`، `dompurify` (XSS). نتيجة `npm audit`: صفر ثغرات.
- شاشة دخول جديدة مع زر إظهار كلمة المرور وخيار حفظ بيانات الدخول مشفّرة؛ لوحة أوامر `Ctrl+K`؛ التثبيت الجديد يبذر حساب مدير واحد فقط (`admin / 12345678` مع إجبار تغيير كلمة المرور عند أول دخول).
- البناء والاختبار: المثبّت يُبنى على GitHub Actions فقط، مع اختبار `upgrade-safety` واختبار ترقية حقيقي على ويندوز قبل النشر (يشترط ظهور نافذة التطبيق فعلياً)، وإضافة نموذج OCR العربي `ara.traineddata` إلى المثبّت، و`latest.yml` مرفقاً في الإصدار كي يظهر إشعار التحديث داخل البرنامج القديم تلقائياً.

## [1.0.0] — 2026-09-30

الإصدار الأول من نظام الأرشفة الإلكتروني EDMS: أرشفة محلية آمنة (SQLite/libSQL + Drizzle ORM)، صلاحيات أدوار متعددة، سجل تدقيق كامل، بحث نصي عربي سريع وكامل، مسح ضوئي عبر WIA، OCR عربي/إنجليزي عبر Tesseract، نسخ احتياطي شامل، ومثبّت ويندوز NSIS غير موقّع (SmartScreen عند أول تشغيل).
