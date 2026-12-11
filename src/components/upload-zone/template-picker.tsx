"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useCallback, useEffect, useState, useRef, type RefObject } from "react";
import { FileText, ChevronDown, Loader2, RefreshCw } from "lucide-react";

export interface Template {
  id: number;
  name: string;
  description: string | null;
  titlePattern: string;
  departmentId: number | null;
  folderId: number | null;
  docType: string | null;
  defaultTags: string | null;
}

interface Props {
  formRef: RefObject<HTMLFormElement | null>;
  onApply: (template: Template) => void;
  onTagNames: (tags: string[]) => void;
}

function isTemplate(value: unknown): value is Template {
  if (!value || typeof value !== "object") return false;
  const template = value as Partial<Template>;
  return Number.isInteger(template.id) && typeof template.name === "string" && typeof template.titlePattern === "string";
}

function setFormValue(form: HTMLFormElement, name: string, value: string) {
  const element = form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`);
  if (element) {
    element.value = value;
    // Controlled consumers need the same notification a user edit produces.
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function clearTemplateValues(formRef: RefObject<HTMLFormElement | null>) {
  const form = formRef.current;
  if (!form) return;
  for (const name of ["title", "departmentId", "folderId", "docType", "description"]) {
    setFormValue(form, name, "");
  }
}

export function TemplatePicker({ formRef, onApply, onTagNames }: Props) {
  useLang();
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [appliedId, setAppliedId] = useState<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const requestRef = useRef<AbortController | null>(null);

  const loadTemplates = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/templates", { signal: controller.signal });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = (data as { error?: unknown } | null)?.error;
        throw new Error(typeof message === "string" ? message : `تعذر تحميل القوالب (${response.status})`);
      }
      if (!Array.isArray(data) || !data.every(isTemplate)) throw new Error("بيانات القوالب غير صالحة");
      setTemplates(data);
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setError(cause instanceof Error ? t(cause.message) : t("تعذر تحميل القوالب"));
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
    return () => requestRef.current?.abort();
  }, [loadTemplates]);

  useEffect(() => {
    if (!open) return;
    function handleClick(event: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  function apply(template: Template) {
    setAppliedId(template.id);
    setOpen(false);
    onApply(template);
    onTagNames(template.defaultTags?.split(",").map((tag) => tag.trim()).filter(Boolean) ?? []);
    triggerRef.current?.focus();
  }

  if (loading) {
    return <p role="status" className="mb-4 inline-flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t("جارٍ تحميل القوالب...")}</p>;
  }
  if (error) {
    return (
      <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
        <span>{error}</span>
        <button type="button" onClick={() => void loadTemplates()} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 font-semibold hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <RefreshCw className="h-3 w-3" />{t("إعادة المحاولة")}
        </button>
      </div>
    );
  }
  if (templates.length === 0) {
    return <p className="mb-4 text-xs text-muted-foreground">{t("لا توجد قوالب جاهزة. أكمل الحقول يدوياً.")}</p>;
  }

  return (
    <div ref={panelRef} className="relative mb-4">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{t("قالب سريع")}</span>
        {appliedId !== null && (
          <button
            type="button"
            onClick={() => {
              setAppliedId(null);
              clearTemplateValues(formRef);
              onTagNames([]);
              triggerRef.current?.focus();
            }}
            className="min-h-8 rounded-lg px-2 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >{t("إلغاء")}</button>
        )}
      </div>

      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="upload-template-options"
        className="mt-1.5 flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-start text-sm shadow-sm transition hover:border-primary/30 hover:bg-muted hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {appliedId !== null ? (
          <span className="flex items-center gap-2"><FileText className="h-4 w-4 text-primary" /><span className="font-medium text-foreground">{templates.find((template) => template.id === appliedId)?.name ?? "..."}</span></span>
        ) : (
          <span className="text-muted-foreground">{t("اختر قالباً لملء الحقول تلقائياً...")}</span>
        )}
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>

      {open && (
        <div id="upload-template-options" role="group" aria-label={t("القوالب المتاحة")} className="surface-pop animate-pop absolute start-0 z-20 mt-1.5 w-full overflow-hidden rounded-2xl border border-border bg-card shadow-pop">
          {templates.map((template) => (
            <button
              key={template.id}
              type="button"
              aria-pressed={appliedId === template.id}
              onClick={() => apply(template)}
              className={`flex w-full items-start gap-3 px-3.5 py-3 text-start text-sm transition hover:bg-primary/[0.05] first:rounded-t-2xl last:rounded-b-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${appliedId === template.id ? "bg-primary/5" : ""}`}
            >
              <FileText className="mt-0.5 h-4 w-4 shrink-0 text-primary/60" />
              <span className="min-w-0">
                <span className="block font-medium text-foreground">{template.name}</span>
                {template.description && <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground line-clamp-2">{template.description}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Apply every token occurrence inside the caller's upload form only. */
export function applyTemplateToForm(
  template: Template,
  formRef: RefObject<HTMLFormElement | null>,
  resolveTitle: (currentTitle: string) => string = (currentTitle) => currentTitle,
  now: Date = new Date(),
) {
  const form = formRef.current;
  if (!form) return;
  const titleInput = form.querySelector<HTMLInputElement>('[name="title"]');
  const resolvedTitle = resolveTitle(titleInput?.value ?? "");
  const formattedDate = now.toLocaleDateString("ar-SA");
  const pattern = template.titlePattern || "{{title}}";
  const title = pattern
    .replaceAll("{{title}}", resolvedTitle)
    .replaceAll("{{date}}", formattedDate)
    .trim() || template.name;

  setFormValue(form, "title", title);
  setFormValue(form, "departmentId", template.departmentId?.toString() ?? "");
  setFormValue(form, "folderId", template.folderId?.toString() ?? "");
  setFormValue(form, "docType", template.docType ?? "");
  setFormValue(form, "description", template.description ?? "");
}
