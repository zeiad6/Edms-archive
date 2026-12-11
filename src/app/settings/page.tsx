import {
  Settings as SettingsIcon,
  Files,
  Users,
  Building2,
  HardDrive,
  Database,
  Heart,
  ShieldCheck,
  Layers,
  Code2,
} from "lucide-react";
import { notFound } from "next/navigation";
import { DONATE_URL } from "@/components/brand-marks";
import { db } from "@/db";
import { documents, users, departments, folders } from "@/db/schema";
import { count, sql } from "drizzle-orm";
import { PageHeader, Card, StatCard } from "@/components/ui";
import { GithubMark } from "@/components/github-mark";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { AppearanceSettings } from "@/components/appearance-settings";
import { BackupRestoreCard } from "@/components/settings/backup-restore-card";
import { SystemUpgradeCard } from "@/components/settings/system-upgrade-card";
import { documentVisibilityPredicate, getCurrentUser } from "@/lib/server";
import { can } from "@/lib/permissions";
import { formatBytes } from "@/lib/format";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";
import { APP_VERSION } from "@/lib/version";
import {
  TARGET_SCHEMA_VERSION,
  getSchemaUserVersion,
  listPreUpgradeSnapshots,
  verifyDatabaseIntegrity,
} from "@/lib/upgrade-engine";

export const dynamic = "force-dynamic";

const QUOTA = 5 * 1024 * 1024 * 1024;

const STACK = [
  { name: "Next.js (App Router)", role: "إطار الواجهة والخادم" },
  { name: "libSQL (SQLite) + Drizzle", role: "قاعدة البيانات المحلية و ORM" },
  { name: "Tailwind CSS v4", role: "التصميم والثيمات" },
  { name: "Shadcn UI / Radix", role: "مكونات الواجهة" },
  { name: "AG Grid + DataTables", role: "جداول السجلات" },
  { name: "Fuse.js + Mark.js", role: "البحث الذكي والتلوين" },
];

export default async function SettingsPage() {
  const lang = await getServerLang();
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.view")) notFound();
  const isAdmin = can(user, "settings.manage");
  const visibility = documentVisibilityPredicate(user);

  const [docRow, userRow, deptRow, folderRow, sizeRow, schemaVersion, snapshots, integrity] = await Promise.all([
    db.select({ c: count() }).from(documents).where(visibility),
    db.select({ c: count() }).from(users),
    db.select({ c: count() }).from(departments),
    db.select({ c: count() }).from(folders),
    db.select({ size: sql<string>`coalesce(sum(${documents.fileSize}), 0)` }).from(documents).where(visibility),
    isAdmin ? getSchemaUserVersion() : Promise.resolve(TARGET_SCHEMA_VERSION),
    isAdmin ? listPreUpgradeSnapshots() : Promise.resolve([]),
    isAdmin
      ? verifyDatabaseIntegrity({ enforceForeignKeys: false }).catch(() => ({
          integrityOk: false,
          foreignKeyViolations: -1,
        }))
      : Promise.resolve({ integrityOk: true, foreignKeyViolations: 0 }),
  ]);

  const storage = Number(sizeRow[0]?.size ?? 0);
  const usedPct = Math.min(100, Math.round((storage / QUOTA) * 100));

  return (
    <div className="animate-fadein page-stack">
      <PageHeader
        title={ts(lang, "الإعدادات")}
        subtitle={ts(lang, "نظرة عامة على النظام، تفضيلات المظهر، ومعلومات البنية")}
        icon={<SettingsIcon className="h-5 w-5" />}
      />

      <Tabs defaultValue="overview">
        <TabsList className="mb-6">
          <TabsTrigger value="overview">{ts(lang, "نظرة عامة")}</TabsTrigger>
          <TabsTrigger value="appearance">{ts(lang, "المظهر")}</TabsTrigger>
          <TabsTrigger value="system">{ts(lang, "النظام")}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-5 lg:space-y-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:gap-5">
            <StatCard icon={<Files className="h-5 w-5" />} label="المستندات" value={docRow[0]?.c ?? 0} accent="indigo" />
            <StatCard icon={<Users className="h-5 w-5" />} label="المستخدمون" value={userRow[0]?.c ?? 0} accent="violet" />
            <StatCard icon={<Building2 className="h-5 w-5" />} label="الأقسام" value={deptRow[0]?.c ?? 0} accent="emerald" />
            <StatCard icon={<Layers className="h-5 w-5" />} label="المجلدات" value={folderRow[0]?.c ?? 0} accent="amber" />
          </div>

          <Card className="p-5">
            <h3 className="mb-4 flex items-center gap-2 text-sm font-bold text-foreground">
              <Layers className="h-4 w-4 text-primary" />{ts(lang, "حزمة التقنيات")}</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:gap-4 xl:grid-cols-3">
              {STACK.map((s) => (
                <div key={s.name} className="card-interactive flex items-center gap-3 rounded-2xl border border-border bg-muted/40 p-3.5 sm:p-4">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-card text-primary shadow-sm ring-1 ring-border">
                    <Database className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-foreground" dir="ltr">{s.name}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">{s.role}</div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="appearance">
          <Card className="p-5">
            <h3 className="mb-1 text-sm font-bold text-foreground">{ts(lang, "المظهر")}</h3>
            <p className="mb-4 text-xs text-muted-foreground">{ts(lang, "اختر مظهر الواجهة. يُحفظ الاختيار على جهازك ويُطبّق فوراً.")}</p>
            <AppearanceSettings />
          </Card>
        </TabsContent>

        <TabsContent value="system" className="space-y-5 lg:space-y-6">
          <Card className="flex flex-wrap items-center gap-5 p-5 shadow-card sm:p-6">
            <div
              className="relative flex h-24 w-24 shrink-0 items-center justify-center rounded-full"
              style={{ background: `conic-gradient(var(--primary) ${usedPct * 3.6}deg, var(--muted) 0deg)` }}
            >
              <div className="flex h-[72px] w-[72px] flex-col items-center justify-center rounded-full bg-card">
                <span className="text-lg font-bold text-foreground">{usedPct}%</span>
              </div>
            </div>
            <div>
              <div className="text-sm font-bold text-foreground">{ts(lang, "استخدام التخزين الكائني")}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {formatBytes(storage)} مستخدم من {formatBytes(QUOTA)}
              </div>
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3 w-3" />{ts(lang, "تخزين محلي آمن · صلاحيات · تدقيق · بث آمن")}</div>
            </div>
          </Card>

          <Card className="p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground">
              <HardDrive className="h-4 w-4 text-primary" />{ts(lang, "معلومات النظام")}</h3>
            <dl className="grid gap-2.5 text-sm sm:grid-cols-2 lg:gap-3">
              <Info k="إصدار النظام" v={`EDMS ${APP_VERSION} (ZeidexSoft)`} />
              <Info k="مستوى مخطط قاعدة البيانات" v={`PRAGMA user_version = ${schemaVersion} (المستهدف: ${TARGET_SCHEMA_VERSION})`} />
              <Info k="المحرك" v="Next.js App Router + API Routes" />
              <Info k="قاعدة البيانات" v="libSQL (SQLite WAL) — ملف محلي" />
              <Info k="البحث" v="SQLite FTS5 · Fuse.js · البحث العربي الذكي" />
              <Info k="الجداول والعرض" v="AG Grid + عرض البطاقات الشبكية + معاينة سريعة" />
              <Info k="الواجهة" v="React 19.2 · Radix UI · RTL/LTR" />
            </dl>
          </Card>

          {isAdmin && (
            <SystemUpgradeCard
              initialData={{
                appVersion: APP_VERSION,
                schemaVersion,
                targetSchemaVersion: TARGET_SCHEMA_VERSION,
                integrityOk: integrity.integrityOk,
                foreignKeyViolations: integrity.foreignKeyViolations,
                snapshots: snapshots.map((s) => ({
                  name: s.name,
                  size: s.size,
                  createdAt: s.createdAt,
                  version: s.version,
                })),
              }}
            />
          )}

          {isAdmin && <BackupRestoreCard />}

          <Card className="p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground">
              <Code2 className="h-4 w-4 text-primary" />{ts(lang, "حول البرنامج")}</h3>
            <p className="text-xs leading-relaxed text-muted-foreground">{ts(lang, "نظام إدارة وثائق إلكترونية: حفظ آمن على التخزين المحلي، بحث نصي (سريع وكامل)، صلاحيات متعددة الأدوار، سجل تدقيق، ونسخ احتياطي شامل.")}</p>
            <div className="mt-4 flex items-center gap-3 rounded-xl bg-muted/50 px-4 py-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Code2 className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-foreground">{ts(lang, "تم تطوير البرنامج بواسطة ZeidexSoft")}</div>
                <div className="text-xs text-muted-foreground">
                  <a href="https://zeidexlink.zeidexsoft.com/zeidex" target="_blank" rel="noopener noreferrer" dir="ltr" className="transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    zeidexlink.zeidexsoft.com/zeidex
                  </a>
                </div>
              </div>
              <a
                href="https://github.com/zeiad6/Edms-archive"
                target="_blank"
                rel="noopener noreferrer"
                aria-label={ts(lang, "مستودع المشروع على GitHub")}
                title="GitHub — zeiad6/Edms-archive"
                className="shrink-0 rounded-xl border border-border bg-card p-2.5 text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <GithubMark className="h-5 w-5" />
              </a>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <a
                href="https://github.com/zeiad6/Edms-archive"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <GithubMark className="h-3.5 w-3.5" />{ts(lang, "مستودع المشروع")}
              </a>
              <a
                href={DONATE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Heart className="h-3.5 w-3.5" aria-hidden />{ts(lang, "تبرّع لدعم المشروع")}
              </a>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Info({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/40 px-3.5 py-2.5">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="font-medium text-foreground">{v}</dd>
    </div>
  );
}
