"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileText, Plus } from "lucide-react";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";
import { PageHeader } from "@/components/ui";
import { TemplateNotice } from "@/components/templates/template-notice";
import { TemplateSearchBar } from "@/components/templates/template-search-bar";
import { TemplateForm } from "@/components/templates/template-form";
import { TemplateList } from "@/components/templates/template-list";
import {
  defaultForm,
  isDeptFolderList,
  isTemplate,
  isTemplateList,
  validateTemplateForm,
  type DeptFolder,
  type Template,
  type TemplateFormValues,
} from "@/components/templates/template-types";
import { filterTemplates } from "@/lib/template-utils";

function localizedError(error: unknown, lang: "ar" | "en", fallbackAr: string, fallbackEn: string) {
  const message = error instanceof Error ? error.message : "";
  if (!message) return lang === "en" ? fallbackEn : fallbackAr;
  const translated = t(message);
  const isArabic = /[\u0600-\u06ff]/.test(message);
  if (lang === "en" && isArabic && translated === message) return fallbackEn;
  if (lang === "ar" && !isArabic) return fallbackAr;
  return translated;
}

async function responseData(response: Response): Promise<unknown> {
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string"
      ? data.error
      : "فشل الاتصال";
    throw new Error(message);
  }
  if (data === null) throw new Error("استجابة الخادم غير صالحة");
  return data;
}

export default function TemplatesPage() {
  const { lang } = useLang();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [depts, setDepts] = useState<DeptFolder[]>([]);
  const [folders, setFolders] = useState<DeptFolder[]>([]);
  const [busy, setBusy] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Template | null>(null);
  const [form, setForm] = useState<TemplateFormValues>({ ...defaultForm });
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const loadSequence = useRef(0);
  const savingRef = useRef(false);
  const deletingRef = useRef(false);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setBusy(true);
    setLoadError(null);
    try {
      const [templateResponse, departmentResponse, folderResponse] = await Promise.all([
        fetch("/api/templates?all=1", { cache: "no-store" }),
        fetch("/api/quick/department", { cache: "no-store" }),
        fetch("/api/quick/folder", { cache: "no-store" }),
      ]);
      const [templateData, departmentData, folderData] = await Promise.all([
        responseData(templateResponse),
        responseData(departmentResponse),
        responseData(folderResponse),
      ]);
      if (!isTemplateList(templateData) || !isDeptFolderList(departmentData) || !isDeptFolderList(folderData)) {
        throw new Error("استجابة الخادم غير صالحة");
      }
      if (sequence !== loadSequence.current) return;
      setTemplates(templateData);
      setDepts(departmentData);
      setFolders(folderData);
    } catch (error) {
      if (sequence !== loadSequence.current) return;
      setTemplates([]);
      setDepts([]);
      setFolders([]);
      setLoadError(localizedError(
        error,
        lang,
        "تعذّر تحميل قوالب المستندات",
        "Document templates could not be loaded.",
      ));
    } finally {
      if (sequence === loadSequence.current) setBusy(false);
    }
  }, [lang]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setEditing(null);
    setForm({ ...defaultForm });
    setShowForm(true);
    setMsg(null);
  }

  function openEdit(template: Template) {
    setEditing(template);
    setForm({
      name: template.name,
      description: template.description ?? "",
      titlePattern: template.titlePattern,
      departmentId: template.departmentId?.toString() ?? "",
      folderId: template.folderId?.toString() ?? "",
      docType: template.docType ?? "",
      defaultTags: template.defaultTags ?? "",
      status: template.status,
    });
    setShowForm(true);
    setMsg(null);
  }

  function updateForm(patch: Partial<TemplateFormValues>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const validationError = validateTemplateForm(form, folders);
    if (validationError) {
      setMsg({
        type: "err",
        text: localizedError(
          new Error(validationError),
          lang,
          "يرجى التحقق من حقول القالب",
          "Please check the template fields.",
        ),
      });
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setMsg(null);
    try {
      const body = {
        ...(editing ? { id: editing.id } : {}),
        ...form,
        departmentId: form.departmentId ? Number(form.departmentId) : null,
        folderId: form.folderId ? Number(form.folderId) : null,
      };
      const response = await fetch("/api/templates", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await responseData(response);
      if (!isTemplate(data)) throw new Error("استجابة الخادم غير صالحة");
      setMsg({
        type: "ok",
        text: editing ? t("تم تحديث القالب بنجاح") : t("تم إنشاء القالب بنجاح"),
      });
      setShowForm(false);
      setEditing(null);
      await load();
    } catch (error) {
      setMsg({
        type: "err",
        text: localizedError(error, lang, "فشل حفظ القالب", "The template could not be saved."),
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const filteredTemplates = useMemo(
    () => filterTemplates(templates, search),
    [templates, search],
  );

  async function handleDelete(id: number) {
    if (deletingRef.current) return;
    const question = lang === "en"
      ? "Permanently delete this template? This cannot be undone."
      : "سيتم حذف هذا القالب نهائياً. لا يمكن التراجع عن هذا الإجراء. هل تريد المتابعة؟";
    if (!window.confirm(question)) return;

    deletingRef.current = true;
    setDeletingId(id);
    setMsg(null);
    try {
      const response = await fetch(`/api/templates?id=${id}`, { method: "DELETE" });
      await responseData(response);
      setMsg({ type: "ok", text: lang === "en" ? "Template deleted" : "تم حذف القالب" });
      await load();
    } catch (error) {
      setMsg({
        type: "err",
        text: localizedError(error, lang, "فشل حذف القالب", "The template could not be deleted."),
      });
    } finally {
      deletingRef.current = false;
      setDeletingId(null);
    }
  }

  return (
    <div className="animate-fadein page-stack">
      <PageHeader
        title={t("قوالب المستندات")}
        subtitle={t("أنشئ قوالب لرفع المستندات بسرعة دون إعادة إدخال البيانات الوصفية")}
        icon={<FileText className="h-5 w-5" />}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground shadow-md shadow-primary/25 transition-all duration-150 hover:-translate-y-px hover:bg-primary/90 hover:shadow-lg active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />{t("قالب جديد")}</button>
        }
      />

      <TemplateNotice msg={msg} />

      {!showForm && (
        <TemplateSearchBar search={search} onChange={setSearch} onClear={() => setSearch("")} />
      )}

      {showForm && (
        <TemplateForm
          editing={editing}
          form={form}
          saving={saving}
          depts={depts}
          folders={folders}
          onChange={updateForm}
          onSubmit={handleSave}
          onCancel={() => setShowForm(false)}
        />
      )}

      <TemplateList
        busy={busy}
        error={loadError}
        templates={filteredTemplates}
        search={search}
        deletingId={deletingId}
        onEdit={openEdit}
        onDelete={(id) => void handleDelete(id)}
        onRetry={() => void load()}
      />
    </div>
  );
}
