"use client";

import { Fingerprint, Globe, Heart, ShieldCheck, Sparkles } from "lucide-react";
import {
  DEV_EMAIL,
  DEV_GITHUB_URL,
  DEV_NAME,
  DEV_TIKTOK_URL,
  DEV_WEBSITE_URL,
  DEV_YOUTUBE_URL,
  DONATE_URL,
  MailMark,
  TikTokMark,
  YouTubeMark,
} from "@/components/brand-marks";
import { GithubMark } from "@/components/github-mark";
import { LoginForm } from "./login-form";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

function CapabilityStrip() {
  const items = [
    { icon: ShieldCheck, label: t("صلاحيات متعددة الأدوار") },
    { icon: Fingerprint, label: t("سجل تدقيق كامل") },
    { icon: Sparkles, label: t("بحث نصي عربي") },
  ];
  return (
    <ul className="grid grid-cols-3 gap-2 px-6 pb-6">
      {items.map(({ icon: Icon, label }) => (
        <li
          key={label}
          className="flex flex-col items-center gap-1.5 rounded-xl border border-border bg-muted/50 px-2 py-2.5 text-center transition-colors duration-150 hover:bg-muted"
        >
          <Icon className="h-3.5 w-3.5 text-primary" aria-hidden />
          <span className="text-[10px] font-semibold leading-tight text-muted-foreground">{label}</span>
        </li>
      ))}
    </ul>
  );
}

function DevCredits() {
  useLang();
  const linkClass =
    "rounded-md p-1 text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="mt-5 border-t border-border pt-4">
      <p className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-[11px] leading-relaxed text-muted-foreground">
        {t("تم تطوير البرنامج بواسطة")}
        <span className="font-semibold text-foreground">{DEV_NAME}</span>
        <span aria-hidden className="text-muted-foreground/40">·</span>
        <a
          href={`mailto:${DEV_EMAIL}`}
          dir="ltr"
          className="transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {DEV_EMAIL}
        </a>
      </p>
      <p className="mt-1.5 flex items-center justify-center gap-2">
        <a href={DEV_WEBSITE_URL} target="_blank" rel="noopener noreferrer" aria-label={t("موقع المطور")} title={DEV_WEBSITE_URL} className={linkClass}>
          <Globe className="h-3.5 w-3.5" aria-hidden />
        </a>
        <a href={DEV_GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label={t("مستودع المشروع على GitHub")} title="GitHub" className={linkClass}>
          <GithubMark className="h-3.5 w-3.5" />
        </a>
        <a href={DEV_TIKTOK_URL} target="_blank" rel="noopener noreferrer" aria-label={t("حساب المطور على تيك توك")} title="TikTok" className={linkClass}>
          <TikTokMark className="h-3.5 w-3.5" />
        </a>
        <a href={DEV_YOUTUBE_URL} target="_blank" rel="noopener noreferrer" aria-label={t("قناة المطور على يوتيوب")} title="YouTube" className={linkClass}>
          <YouTubeMark className="h-3.5 w-3.5 text-[#FF0000]" />
        </a>
        <a href={`mailto:${DEV_EMAIL}`} aria-label={DEV_EMAIL} title={DEV_EMAIL} className={linkClass}>
          <MailMark className="h-3.5 w-3.5" />
        </a>
      </p>
      <a
        href={DONATE_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("تبرّع لدعم المشروع")}
        title={t("تبرّع لدعم المشروع")}
        className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary/25 bg-primary/10 px-3 py-1.5 text-[11px] font-semibold text-primary transition hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Heart className="h-3.5 w-3.5" aria-hidden />
        {t("تبرّع لدعم المشروع")}
      </a>
    </div>
  );
}

/** Normal username/password authentication only; no public account directory. */
export function LoginTabs() {
  useLang();
  return (
    <>
      <div className="surface-dialog animate-pop overflow-hidden rounded-2xl border border-border bg-card/80 backdrop-blur-xl">
        <LoginForm />
        <CapabilityStrip />
      </div>
      <DevCredits />
    </>
  );
}
