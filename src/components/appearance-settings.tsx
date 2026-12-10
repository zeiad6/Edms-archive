"use client";

import { Moon, Sun, Monitor } from "lucide-react";
import { useThemePreference, type ThemePreference } from "@/components/theme-provider";
import { cn } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

const options: Array<{ key: ThemePreference; label: string; icon: typeof Sun }> = [
  { key: "light", label: "نهاري", icon: Sun },
  { key: "dark", label: "ليلي", icon: Moon },
  { key: "system", label: "تلقائي", icon: Monitor },
];

export function AppearanceSettings() {
  useLang();
  const { preference, setPreference } = useThemePreference();

  return (
    <fieldset>
      <legend className="sr-only">{t("المظهر")}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {options.map((option) => {
          const Icon = option.icon;
          const active = preference === option.key;
          const id = `appearance-theme-${option.key}`;
          return (
            <div key={option.key} className="relative">
              <input
                id={id}
                type="radio"
                name="appearance-theme"
                value={option.key}
                checked={active}
                onChange={() => setPreference(option.key)}
                className="peer sr-only"
              />
              <label
                htmlFor={id}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-2 rounded-2xl border p-5 shadow-soft transition hover:-translate-y-0.5 hover:shadow-card active:translate-y-0 peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2",
                  active
                    ? "border-primary bg-primary/5 shadow-card ring-2 ring-primary/20"
                    : "border-border bg-card hover:border-primary/30 hover:bg-muted",
                )}
              >
                <span className={cn(
                  "flex h-11 w-11 items-center justify-center rounded-xl shadow-soft",
                  active ? "bg-primary text-primary-foreground shadow-md shadow-primary/30" : "bg-muted text-muted-foreground",
                )}>
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <span className={cn("text-sm font-semibold", active ? "text-primary" : "text-foreground")}>{t(option.label)}</span>
              </label>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
