"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { setLang as setModuleLang, type Lang } from "@/lib/i18n";

interface LangContextValue {
  lang: Lang;
  setLang: (language: Lang) => void;
  isPending: boolean;
}

const LangContext = createContext<LangContextValue>({
  lang: "ar",
  setLang: () => {},
  isPending: false,
});

function applyLang(language: Lang) {
  setModuleLang(language);
  document.documentElement.lang = language;
  document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  try {
    document.cookie = `lang=${language}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // Root direction and React state still apply when cookies are unavailable.
  }
}

export function LangProvider({ children, initialLang }: { children: ReactNode; initialLang: Lang }) {
  const router = useRouter();
  const [lang, setLangState] = useState<Lang>(initialLang);
  const [isPending, startTransition] = useTransition();
  const initialized = useRef(false);

  // The cookie-derived server language is the only initialization authority.
  // Synchronize the legacy translation module before descendants render.
  if (!initialized.current) {
    setModuleLang(initialLang);
    initialized.current = true;
  }

  useEffect(() => {
    setModuleLang(initialLang);
    setLangState(initialLang);
    applyLang(initialLang);
    try {
      localStorage.setItem("lang", initialLang);
    } catch {
      // The cookie remains authoritative when storage is unavailable.
    }
  }, [initialLang]);

  const setLang = useCallback((language: Lang) => {
    if (language === lang) return;
    applyLang(language);
    setLangState(language);
    try {
      localStorage.setItem("lang", language);
    } catch {
      // The cookie and React state still provide the selected language.
    }
    startTransition(() => router.refresh());
  }, [lang, router]);

  const value = useMemo(() => ({ lang, setLang, isPending }), [lang, setLang, isPending]);

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangContextValue {
  return useContext(LangContext);
}

export function LanguageToggle() {
  const { lang, setLang, isPending } = useLang();
  const next: Lang = lang === "ar" ? "en" : "ar";
  const label = next === "en" ? "English" : "العربية";

  return (
    <button
      type="button"
      onClick={() => setLang(next)}
      aria-label={label}
      aria-busy={isPending}
      disabled={isPending}
      title={label}
      className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-card text-foreground transition hover:bg-muted active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-wait disabled:opacity-60"
    >
      <span className="text-xs font-bold" dir="ltr">
        {lang === "ar" ? "EN" : "ع"}
      </span>
    </button>
  );
}
