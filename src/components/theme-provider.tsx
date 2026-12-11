"use client";

import { useCallback, useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

export type ThemePreference = "light" | "dark" | "system";

export function resolveTheme(preference: ThemePreference, systemDark: boolean): boolean {
  return preference === "dark" || (preference === "system" && systemDark);
}

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem("theme");
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    // Fall back to the product's existing light default.
  }
  return "light";
}

export function applyThemePreference(preference: ThemePreference, persist = true): void {
  const dark = resolveTheme(preference, window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.dataset.theme = preference;
  if (!persist) return;
  try {
    localStorage.setItem("theme", preference);
  } catch {
    // The current document still reflects the selected preference.
  }
}

/** Reactively tracks whether the document root currently has the dark class. */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const sync = () => setDark(document.documentElement.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

export function useThemePreference() {
  const dark = useIsDark();
  const [preference, setPreferenceState] = useState<ThemePreference>("light");

  useEffect(() => {
    const initial = readPreference();
    setPreferenceState(initial);
    applyThemePreference(initial, false);
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const followSystem = () => {
      if (preference === "system") applyThemePreference("system", false);
    };
    media.addEventListener("change", followSystem);
    return () => media.removeEventListener("change", followSystem);
  }, [preference]);

  useEffect(() => {
    const syncAcrossTabs = (event: StorageEvent) => {
      if (event.key !== "theme") return;
      const next = readPreference();
      setPreferenceState(next);
      applyThemePreference(next, false);
    };
    window.addEventListener("storage", syncAcrossTabs);
    return () => window.removeEventListener("storage", syncAcrossTabs);
  }, []);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    applyThemePreference(next);
  }, []);

  return { dark, preference, setPreference };
}

export function ThemeToggle() {
  useLang();
  const { dark, setPreference } = useThemePreference();

  return (
    <button
      type="button"
      onClick={() => setPreference(dark ? "light" : "dark")}
      aria-label={dark ? t("تبديل الوضع النهاري") : t("تبديل الوضع الليلي")}
      aria-pressed={dark}
      title={dark ? t("الوضع النهاري") : t("الوضع الليلي")}
      className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-card text-foreground transition hover:bg-muted active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <Sun className={`h-[18px] w-[18px] transition-all ${dark ? "scale-100 rotate-0 opacity-100" : "scale-0 -rotate-90 opacity-0"} absolute`} aria-hidden />
      <Moon className={`h-[18px] w-[18px] transition-all ${dark ? "scale-0 rotate-90 opacity-0" : "scale-100 rotate-0 opacity-100"} absolute`} aria-hidden />
    </button>
  );
}
