<div align="center">

<img src="./public/icon.svg" width="112" alt="شعار أرشيف — EDMS Archive logo">

# أرشيف — نظام الأرشفة الإلكترونية
# EDMS Archive — Electronic Document Management System

**منصة مؤسسية لإدارة المستندات والموافقات والمسح الضوئي، بالعربية والإنجليزية، على الويب وسطح المكتب.**

**An institutional document, approval, and scanning platform with Arabic RTL and English LTR interfaces, available on the web and Windows desktop.**

[⬇️ أحدث إصدار مستقر / Latest stable release](https://github.com/zeiad6/Edms-archive/releases/latest) · [التوثيق / Documentation](./docs/ARCHITECTURE.md) · [الأمان / Security](./SECURITY.md) · [المساهمة / Contributing](./CONTRIBUTING.md)

![CI](https://github.com/zeiad6/Edms-archive/actions/workflows/ci.yml/badge.svg)
![Security](https://github.com/zeiad6/Edms-archive/actions/workflows/security.yml/badge.svg)
![Windows Desktop](https://github.com/zeiad6/Edms-archive/actions/workflows/desktop-windows.yml/badge.svg)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)

</div>

## المقدمة | Introduction

أرشيف يجمع إدارة المستندات وإصداراتها والبحث والمعاينة والموافقات والأقسام والصلاحيات والنسخ الاحتياطي في تطبيق واحد. يعمل كخادم Next.js مع SQLite/libSQL وDrizzle، ويتضمن غلاف Electron يشغّل الخادم محلياً على ويندوز دون تثبيت Node.js على جهاز المستخدم.

EDMS Archive combines documents, versions, search, preview, approvals, departments, permissions, and backup in one application. It runs as a Next.js server with SQLite/libSQL and Drizzle, and includes an Electron wrapper that starts the server locally on Windows without requiring a system Node.js installation.

يراعي التطوير الحالي سلامة البيانات أولاً: ترحيلات معاملات، لقطات موثقة، استعادة مجدولة، جلسات قابلة للإلغاء، واختبارات سحابية قابلة للتتبع. لا يتم الاعتماد على ادعاءات الملفات القديمة أو تشغيل سير العمل كدليل نجاح.

Current engineering prioritizes data integrity: transactional migrations, verified snapshots, staged restores, revocable sessions, and traceable cloud verification. Legacy claims and started workflows are not treated as proof of success.

## الميزات | Features

| المجال / Area | ما يقدمه النظام / Implemented behavior |
|---|---|
| المستندات / Documents | رفع وتحقق من الملفات، بيانات وصفية، بحث وتصفية وترقيم، معاينة وتنزيل وتدفق نطاقات، إصدارات، سرية وأقسام، حذف مؤقت ونهائي مع سجل تدقيق. / Validated upload, metadata, search/filter/pagination, preview/download/range streaming, versions, confidentiality/departments, trash and audited deletion. |
| البحث / Search | فهرس FTS5 دائم متزامن مع المستندات، مع مراعاة القسم والسرية والحذف. / Persistent FTS5 synchronized with documents and constrained by department, confidentiality, and deletion policy. |
| المسح والكاميرا / Scanning | أجهزة WIA على ويندوز، صفحات متعددة، ترتيب ومعاينة، كاميرا وباركود، واختبارات مستقلة عن العتاد. / Windows WIA devices, multi-page ordering/preview, camera and barcode, plus hardware-independent fixtures. |
| OCR | التعرف على العربية والإنجليزية عبر Tesseract، معالجة مهام قابلة للاستئناف وربط النص بالمحتوى الحالي. / Arabic/English Tesseract with resumable jobs bound to the current content. |
| الموافقات / Approvals | إرسال واعتماد ورفض مع معاملات ذرية وإشعارات وسجل تدقيق. / Transactional submit/approve/reject with notifications and audit history. |
| الإدارة / Administration | المستخدمون والأقسام والمجلدات والأنواع والوسوم والقوالب والتقارير والإشعارات. / Users, departments, folders, types, tags, templates, reports, and notifications. |
| النسخ والاستعادة / Backup & restore | لقطة SQLite موثقة، أرشيف ZIP، تحقق مستقل، تجهيز غير مدمّر، ودفتر استعادة واسترجاع عند الانقطاع. / Verified SQLite snapshots, ZIP archives, isolated validation, non-destructive staging, and a crash recovery journal. |
| واجهة ثنائية / Bilingual UI | تبديل العربية RTL والإنجليزية LTR، حالات تحميل/خطأ/فراغ، دعم لوحة المفاتيح وتباين محسّن. / Arabic RTL and English LTR, loading/error/empty states, keyboard support, and improved contrast. |

لا يتم توليد مستندات أو حسابات تجريبية في التثبيت الإنتاجي الجديد. يُنشأ قسم أساسي ومدير واحد فقط، مع بيانات اعتماد أولية فريدة.

A fresh production installation creates only one essential department and one administrator with unique bootstrap credentials—not demo users or documents.

## لقطات الشاشة | Screenshots

![لوحة معلومات أرشيف في الإصدار 1.1.0](./public/screenshot-dashboard.png)

الصورة أعلاه توثيق مرئي للإصدار 1.1.0. لقطات البناء الحالي تُنتج أثناء اختبارات Playwright السحابية ولا تُستبدل بصور مصطنعة. روابط الأدلة الحالية:

The image above is the v1.1.0 product screenshot. Current-build screenshots are produced by hosted Playwright tests and are never fabricated:

- [Draft PR #2 — current checks](https://github.com/zeiad6/Edms-archive/pull/2/checks)
- `browser-e2e-evidence` artifact: fresh admin dashboard, document preview, Arabic RTL and English LTR screenshots.

## البنية التقنية | Technology stack

| الطبقة / Layer | التقنية / Technology |
|---|---|
| الواجهة والخادم / Frontend & server | Next.js 16.5.1, React 19.2.6, TypeScript, Tailwind CSS 4 |
| البيانات / Data | SQLite / libSQL, Drizzle ORM, schema v5 |
| سطح المكتب / Desktop | Electron 43.9.2, electron-builder, NSIS Windows x64 |
| الملفات / Files | Local versioned storage and thumbnail generation with Sharp |
| OCR / scanning | Tesseract Arabic/English, PDF.js, WIA PowerShell, ZXing |
| الاختبارات / Testing | Vitest, Testing Library, Playwright, axe-core, GitHub Actions |
| التسليم / Delivery | CodeQL, dependency review, secret scanning, CycloneDX SBOM, SHA-256, build provenance |

مخطط النظام / System context:

```mermaid
flowchart LR
  User[Arabic / English operator]
  Win[Electron Windows shell]
  Web[Web browser]
  Next[Next.js single Node process]
  DB[(SQLite / libSQL)]
  Files[(Document storage)]
  OCR[Tesseract]
  CI[GitHub Actions / Releases]
  User --> Win
  User --> Web
  Win -->|authenticated loopback| Next
  Web --> Next
  Next --> DB
  Next --> Files
  Next --> OCR
  Win --> CI
```

التفاصيل والمخططات التسعة للمصادقة والمستندات وOCR وقاعدة البيانات والنسخ وElectron وCI/CD موجودة في [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md). لا توجد خدمات مصغرة أو متطلبات ORM جديدة.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for all nine implementation diagrams. No microservices or ORM migration are required.

## التثبيت على ويندوز | Windows installation

1. نزّل `EDMS-Archive-*-Setup-x64.exe` من [أحدث إصدار مستقر](https://github.com/zeiad6/Edms-archive/releases/latest) وطابق قيمة SHA-256 عند توفرها.
2. شغّل المثبّت. يمكن تثبيت الإصدار الجديد فوق القديم مع الاحتفاظ ببيانات `%APPDATA%`.
3. عند أول تشغيل، اقرأ ملف `data/bootstrap-credentials.json` المحلي أو عرضه غلاف التطبيق. لا توجد كلمة مرور افتراضية مشتركة.
4. سجّل الدخول باسم `admin` وكلمة المرور الفريدة، ثم اختر كلمة مرور شخصية مختلفة. تُستهلك بيانات التهيئة ولا تُكتب في السجلات.
5. أنشئ نسخة احتياطية قبل الترقية وتحقق من المستخدمين والمستندات والموافقات بعدها.

### English

1. Download the x64 Setup from [the latest stable release](https://github.com/zeiad6/Edms-archive/releases/latest) and compare its SHA-256 when available.
2. Run the installer. An existing installation can be upgraded in place while preserving user data.
3. On first run, use the unique credential in the local `data/bootstrap-credentials.json` hand-off. There is no shared default password.
4. Sign in as `admin` and choose a different personal password. The bootstrap entry is consumed and is not written to logs.
5. Back up before upgrading and verify users, documents, approvals, and settings afterward.

Stable releases additionally verify Authenticode publisher identity. An unsigned CI candidate is not described as a publisher-verified stable release.

## الترقية والاستعادة | Upgrade and recovery

- [دليل الترقية / Upgrade guide](./docs/UPGRADE_GUIDE.md)
- [توافق الإصدارات والمخططات / Compatibility policy](./docs/UPGRADE_COMPATIBILITY.md)
- [مخططات قاعدة البيانات / Database migrations](./docs/DATABASE_MIGRATIONS.md)
- [النسخ والاستعادة / Backup and restore](./docs/BACKUP_AND_RESTORE.md)

قبل الترقية، أوقف التطبيق وأنشئ نسخة احتياطية. يشمل الترحيل الحالي مخطط الجلسات (v4) ومهام OCR وFTS5 (v5). تبقى كلمات المرور المكتملة و`AUTH_SECRET` كما هي، بينما تُستبدل فقط بيانات الاعتماد الفارغة أو المشتركة القديمة ببيانات تفعيل فريدة. تُبطل كوكيز UID القديمة ويتم تسجيل الدخول من جديد.

Before upgrading, stop the app and create a backup. Schema v4 adds revocable sessions and v5 adds durable OCR jobs and persistent FTS5. Completed password hashes and `AUTH_SECRET` are preserved; only NULL/shared legacy credentials are rotated. Legacy UID cookies are intentionally invalidated.

عند الاستعادة، لا يحذف المسار ملفات WAL/SHM الحية ولا يستبدل قاعدة البيانات بناءً على الترويسة فقط. تتم الاستعادة من مجلد تجهيز موثق ثم يطبقها Electron أثناء إيقاف الخادم مع دفتر استرجاع. الاستعادة الناجحة عبر HTTP تعني «تم التجهيز» وليس «تم التطبيق».

Restore never deletes live WAL/SHM or trusts a magic header alone. It stages a validated generation, then Electron applies it while the server is stopped with a recovery journal. An HTTP success means staged, not applied.

## الأمان | Security model

- كلمات مرور scrypt وكوكيز HMAC موقّعة، لكن التحقق الفعلي يتم عبر جلسات قاعدة البيانات ذات الانتهاء والإلغاء.
- صلاحيات أدوار وأقسام وسرية على الخادم، مع منع الوصول للمستندات المحذوفة والمستخدمين المعطلين.
- عزل سياق Electron وتعطيل Node integration وفرض sandbox والتحقق من main frame والمنفذ الأصلي.
- رمز loopback عشوائي لكل تشغيل لا يظهر في URL أو السجلات، ولا يُقبل خادم آخر على المنفذ بدونه.
- حفظ اسم المستخدم فقط، لا حفظ كلمة المرور أو فك تشفيرها عبر JavaScript.
- فحص توقيع الملفات وSVG عبر DOMPurify في DOM حقيقي، وحدود ZIP والمسارات والروابط الرمزية.
- تدقيق تبعيات الإنتاج والتطوير، CodeQL، فحص الأسرار، SBOM، وتحقق Authenticode للإصدار المستقر.

For implementation and disclosure details, see [SECURITY.md](./SECURITY.md) and [docs/SECURITY_AUDIT.md](./docs/SECURITY_AUDIT.md).

## متغيرات البيئة | Environment variables

| المتغير / Variable | الغرض / Purpose |
|---|---|
| `AUTH_SECRET` | مفتاح HMAC فريد لكل تثبيت، ≥32 حرفاً في إنتاج الويب. لا يُعاد توليده أثناء ترقية عادية. / Unique per-install HMAC secret; never regenerated on ordinary upgrades. |
| `DATABASE_URL` | مسار SQLite محلي بصيغة `file:` وله الأولوية على `EDMS_DATA_DIR`. / Local database URL, taking precedence over `EDMS_DATA_DIR`. |
| `EDMS_DATA_DIR` | بيانات التطبيق عند غياب `DATABASE_URL`. / Default data root when no URL is set. |
| `EDMS_STORAGE_DIR` | جذر المستندات والمصغرات. / Document and thumbnail root. |
| `EDMS_SCRIPTS_DIR` | جذر سكربتات المسح القابلة للكتابة. / Writable scanner-script root. |
| `NEXT_PUBLIC_APP_URL` | عنوان HTTPS الفعلي في إنتاج الويب. / Actual production HTTPS origin. |
| `EDMS_LOOPBACK_TOKEN` | رمز مصادقة داخلي لكل تشغيل Electron، لا يُسجّل. / Per-boot Electron loopback credential, never logged. |
| `TESSERACT_PATH` / `TESSERACT_SRC` | مسار محرك OCR اختياري. / Optional OCR engine path. |
| `TESSDATA_PREFIX` | مجلد نماذج العربية والإنجليزية. / Arabic/English model directory. |
| `NEXT_PUBLIC_DONATE_URL` | رابط HTTPS اختياري للتبرع. / Optional exact HTTPS donation URL. |
| `EDMS_SEED_DEMO_DATA` | بيانات اختبار فقط عند `true` خارج الإنتاج؛ اتركه غير مضبوط في الإنتاج. / Test fixtures only outside production. |

راجع [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) لمتطلبات التشغيل والنشر وقيود العملية الواحدة.

## الاختبارات والتحقق السحابي | Cloud verification

كل البناء والاختبارات ومسح التبعيات والتغليف والتحقق من الإصدار يعمل على GitHub Actions. لا يحتاج المالك إلى تثبيت الحزم أو تشغيل خادم بناء على جهازه.

All builds, tests, dependency scans, packaging, benchmarks, and release verification run on GitHub-hosted runners. The owner does not need a local build server.

| Workflow | الغرض / Purpose |
|---|---|
| CI | TypeScript, whole-repository ESLint, unit/integration tests, Electron security tests, coverage, and production build. |
| Security | Production/full-tree audits, secret scanning, CodeQL, dependency review, SBOM, and license policy. |
| Database compatibility | Fresh/legacy schemas, WAL, rollback/restore, repeated boot, and isolated seed invariants. |
| Browser E2E | Fresh activation, login/logout/replay, documents, backup, Arabic/English, screenshots, and axe checks. |
| Performance | Same-fixture FTS correctness/timing samples and bundle-size evidence. |
| Windows Desktop | Native rebuild, pinned OCR, NSIS candidate, sandboxed startup, upgrades, and SHA-256/provenance. |
| Release | Exact versions, every mandatory gate, signing, SBOM, checksums, and final asset verification. |

دليل الاختبارات وقواعد تفسير النتائج: [docs/TESTING.md](./docs/TESTING.md). استراتيجية الاختبار الأصلية: [docs/TEST_STRATEGY.md](./docs/TEST_STRATEGY.md).

## سجل الإصدارات | Release history

- **v1.1.0 (2026-11-18):** Safe Upgrade Engine, security hardening, FTS5 Spotlight, streaming PDF viewer. Installer and update metadata are published.
- **Unreleased enterprise series:** unique activation, revocable sessions, schema v5, restore journal, OCR jobs, hardened document workflows, UI reliability, and cloud pipelines. Verification status is reported in [docs/SECURITY_AUDIT.md](./docs/SECURITY_AUDIT.md) and [CHANGELOG.md](./CHANGELOG.md).

See the [full changelog](./CHANGELOG.md) and [release notes](./RELEASE_NOTES.md) for implemented changes and known limitations.

## استكشاف الأخطاء | Troubleshooting

### لا أستطيع تسجيل الدخول / Cannot sign in

تأكد أن ملف `bootstrap-credentials.json` موجود وأن بيانات التهيئة لم تُستهلك. كلمة المرور الافتراضية القديمة `12345678` غير مقبولة للحسابات الجديدة. لا تطبع الملف أو تشاركه. بعد تغيير كلمة المرور، استخدم الجديدة فقط.

Check whether the bootstrap file has already been consumed. The historical shared password is not accepted for new accounts. Never print or share the hand-off file; after activation, use only the new password.

### فشلت الترقية أو الاستعادة / Upgrade or restore failed

أوقف EDMS ولا تحذف `restore-pending.json` أو `restore-journal.json` أو مجلدي `restore-staging` و`restore-rollback`. اتبع [دليل الترقية](./docs/UPGRADE_GUIDE.md) و[النسخ والاستعادة](./docs/BACKUP_AND_RESTORE.md). لا تنسخ قاعدة البيانات فوق اتصال مفتوح ولا تخلط قاعدة قديمة بتخزين جديد.

Stop EDMS and preserve pending/journal/staging/rollback artifacts. Follow the recovery guides; never replace an open database or mix generations.

### لا يعمل الماسح أو الكاميرا / Scanner or camera is unavailable

WIA متاح فقط على ويندوز. اختبارات المحاكاة والأجهزة الوهمية لا تثبت عمل الماسح الحقيقي. تحقق من صلاحية الكاميرا في المتصفح والنظام، واستخدم نتائج العتاد المؤرخة إن وجدت.

WIA is Windows-only. Simulation and fake-camera tests do not prove physical scanner compatibility. Check browser/OS permission and look for dated hardware evidence instead of assuming support.

### لم يتوفر توقيع المثبّت / Installer is unsigned

التوقيع الناشر مطلوب للإصدار المستقر الجديد. إذا لم تكن شهادة Authenticode مهيأة، يبقى النشر متوقفاً؛ لا تعتبر ملف SHA-256 بديلاً عن توقيع الناشر.

Publisher signing is mandatory for a new stable release. If no Authenticode certificate is configured, publication remains blocked; a checksum is not a publisher signature.

## القيود الحالية | Known limitations

- Physical WIA hardware is not certified by GitHub-hosted runners; hardware-independent tests do not replace a real-device pass.
- No Authenticode signing secrets were configured at audit time. Stable publication remains blocked until a certificate and expected thumbprint are supplied.
- Performance claims require the retained same-fixture measurements in `performance.yml`; source review alone is not a benchmark.
- Multi-process/multi-replica deployment against one SQLite file is unsupported. Use exactly one Node process.
- Some restore, OCR, camera, PDF, and Windows behaviors remain subject to their actual cloud job results. Unverified items are not advertised as tested.

## المساهمة والرخصة | Contributing and license

اقرأ [CONTRIBUTING.md](./CONTRIBUTING.md) لقواعد الفروع والاختبارات والتوثيق وسلامة البيانات، و[SECURITY.md](./SECURITY.md) للإبلاغ الخاص عن الثغرات.

EDMS Archive is licensed under [Apache License 2.0](./LICENSE). The package metadata declares `Apache-2.0`; third-party license inventories are generated in the security workflow.

---

<div align="center">

**تم التطوير بواسطة ZeidexSoft · Developed by ZeidexSoft**

[الموقع / Website](https://zeidexlink.zeidexsoft.com/zeidex) · [GitHub](https://github.com/zeiad6/Edms-archive) · [الإصدارات / Releases](https://github.com/zeiad6/Edms-archive/releases)

</div>
