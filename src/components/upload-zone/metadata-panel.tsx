"use client";
import { t as tr } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useId, useState } from "react";
import { Plus, Loader2, UploadCloud, CheckCircle2 } from "lucide-react";
import { formatBytes } from "@/lib/format";
import { Field, inputCls } from "./shared";
import type { FileItem } from "./types";

interface Option {
  id: number;
  name: string;
}

export function MetadataPanel({
  departments,
  folders,
  docTypes,
  files,
  selectedTags,
  busy,
  doneCount,
  allDone,
  onReset,
}: {
  departments: Option[];
  folders: Option[];
  docTypes: string[];
  files: FileItem[];
  selectedTags: number[];
  busy: boolean;
  doneCount: number;
  allDone: boolean;
  onReset: () => void;
}) {
  useLang();
  const listId = useId();
  const [departmentOptions, setDepartmentOptions] = useState(departments);
  const [folderOptions, setFolderOptions] = useState(folders);
  const [departmentId, setDepartmentId] = useState("");
  const [folderId, setFolderId] = useState("");
  const totalSize = files.reduce((sum, file) => sum + file.file.size, 0);

  async function createOption(kind: "department" | "folder") {
    const isDepartment = kind === "department";
    const name = prompt(tr(isDepartment ? "اسم القسم الجديد:" : "اسم المجلد الجديد:"));
    if (!name?.trim()) return;
    const body = new FormData();
    body.set("name", name.trim());
    if (!isDepartment && departmentId) body.set("departmentId", departmentId);
    const response = await fetch(`/api/quick/${kind}`, { method: "POST", body });
    const data = await response.json().catch(() => null) as { id?: unknown; error?: unknown } | null;
    if (!response.ok) {
      throw new Error(typeof data?.error === "string" ? data.error : tr("فشل الحفظ"));
    }
    const id = Number(data?.id);
    if (!Number.isInteger(id) || id <= 0) throw new Error(tr("استجابة الحفظ غير صالحة"));
    const option = { id, name: name.trim() };
    if (isDepartment) {
      setDepartmentOptions((previous) => [...previous.filter((item) => item.id !== id), option]
        .sort((a, b) => a.name.localeCompare(b.name, "ar")));
      setDepartmentId(String(id));
    } else {
      setFolderOptions((previous) => [...previous.filter((item) => item.id !== id), option]
        .sort((a, b) => a.name.localeCompare(b.name, "ar")));
      setFolderId(String(id));
    }
  }

  return (
    <div className="w-full space-y-4">
      <div className="section-card card-sheen w-full">
        <h3 className="mb-4 text-sm font-bold text-foreground">{tr("البيانات الوصفية للمستندات")}</h3>
        <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
          <div className="sm:col-span-2 2xl:col-span-3">
            <Field label={tr("عنوان المستند *")}>
              <input name="title" required placeholder={tr("مثال: عقد توريد أجهزة")} className={inputCls} />
            </Field>
          </div>

          <Field label={tr("الرقم المرجعي")}>
            <input name="docNumber" placeholder={tr("م-2024/001")} className={inputCls} />
          </Field>
          <Field label={tr("تاريخ المستند")}>
            <input name="docDate" type="date" className={inputCls} />
          </Field>
          <Field label={tr("نوع المستند")}>
            <input name="docType" list={`${listId}-types`} placeholder={tr("اختر أو اكتب...")} className={inputCls} />
            <datalist id={`${listId}-types`}>
              {docTypes.map((type) => <option key={type} value={type} />)}
            </datalist>
          </Field>
          <Field label={tr("مصدر المستند")}>
            <input name="source" list={`${listId}-sources`} placeholder={tr("اختر أو اكتب...")} className={inputCls} />
            <datalist id={`${listId}-sources`}>
              <option value="بريد وارد">{tr("بريد وارد")}</option>
              <option value="بريد صادر">{tr("بريد صادر")}</option>
              <option value="فاكس">{tr("فاكس")}</option>
              <option value="يدوي">{tr("يدوي")}</option>
              <option value="داخلي">{tr("داخلي")}</option>
              <option value="أخرى">{tr("أخرى")}</option>
            </datalist>
          </Field>

          <QuickSelect label={tr("القسم")} addLabel={tr("إضافة")} disabled={busy} onAdd={() => createOption("department")}>
            <select
              name="departmentId"
              aria-label={tr("القسم")}
              className={inputCls}
              value={departmentId}
              onChange={(event) => setDepartmentId(event.target.value)}
            >
              <option value="">{tr("— اختر —")}</option>
              {departmentOptions.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </QuickSelect>

          <QuickSelect label={tr("المجلد")} addLabel={tr("إضافة")} disabled={busy} onAdd={() => createOption("folder")}>
            <select
              name="folderId"
              aria-label={tr("المجلد")}
              className={inputCls}
              value={folderId}
              onChange={(event) => setFolderId(event.target.value)}
            >
              <option value="">{tr("— اختر —")}</option>
              {folderOptions.map((folder) => (
                <option key={folder.id} value={folder.id}>{folder.name}</option>
              ))}
            </select>
          </QuickSelect>

          <div className="sm:col-span-2 2xl:col-span-3">
            <Field label={tr("الكلمات المفتاحية")}>
              <input name="keywords" placeholder={tr("مفصولة بفواصل، مثال: عقد، توريد، 2024")} className={inputCls} />
            </Field>
          </div>
          <div className="sm:col-span-2 2xl:col-span-3">
            <Field label={tr("وصف / ملخص")}>
              <textarea name="description" rows={3} placeholder={tr("ملخص موجز لمحتوى المستند...")} className={inputCls} />
            </Field>
          </div>
          <div className="sm:col-span-2 2xl:col-span-3">
            <Field label={tr("ملاحظات")}>
              <textarea name="notes" rows={2} placeholder={tr("ملاحظات داخلية (اختياري)...")} className={inputCls} />
            </Field>
          </div>

          <label className="flex items-center gap-2 text-sm text-muted-foreground sm:col-span-2 2xl:col-span-3">
            <input type="checkbox" name="confidential" className="h-4 w-4 rounded border-border bg-muted text-primary" />
            {tr("مستند سري (تقييد الوصول للمدراء فقط)")}
          </label>
        </div>

        <div className="mt-5 space-y-3">
          <div className="rounded-2xl bg-muted/60 p-3.5 text-xs text-muted-foreground ring-1 ring-inset ring-border/50">
            <div className="flex items-center justify-between"><span>{tr("الملفات المحددة")}</span><span className="font-bold text-foreground">{files.length}</span></div>
            <div className="mt-1 flex items-center justify-between"><span>{tr("الحجم الإجمالي")}</span><span className="font-bold text-foreground">{formatBytes(totalSize)}</span></div>
            {selectedTags.length > 0 && <div className="mt-1 flex items-center justify-between"><span>{tr("الوسوم")}</span><span className="font-bold text-foreground">{selectedTags.length}</span></div>}
          </div>

          <button
            type={allDone ? "button" : "submit"}
            onClick={allDone ? onReset : undefined}
            disabled={busy || files.length === 0}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-md shadow-primary/25 transition hover:shadow-lg hover:shadow-primary/30 hover:opacity-90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : allDone ? <CheckCircle2 className="h-4 w-4" /> : <UploadCloud className="h-4 w-4" />}
            {busy
              ? tr("جارٍ الرفع... ({d}/{f})", { d: doneCount, f: files.length })
              : allDone
                ? tr("بدء رفع جديد — مسح القائمة المكتملة")
                : tr("إيداع {x} في الأرشيف", { x: files.length > 1 ? tr("{n} مستندات", { n: files.length }) : tr("المستند") })}
          </button>
        </div>
      </div>
    </div>
  );
}

function QuickSelect({
  label,
  addLabel,
  onAdd,
  disabled,
  children,
}: {
  label: string;
  addLabel: string;
  onAdd: () => Promise<void>;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  async function handleAdd() {
    if (adding) return;
    setAdding(true);
    setError("");
    try {
      await onAdd();
    } catch (cause) {
      setError(cause instanceof Error ? tr(cause.message) : tr("فشل الحفظ"));
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <button
          type="button"
          onClick={() => void handleAdd()}
          disabled={adding || disabled}
          aria-busy={adding}
          className="inline-flex min-h-8 items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold text-primary transition hover:bg-primary/10 hover:opacity-80 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {adding ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
          {adding ? tr("جارٍ الحفظ...") : addLabel}
        </button>
      </div>
      {children}
      {error && <p role="alert" className="text-[11px] leading-4 text-rose-600 dark:text-rose-400">{error}</p>}
    </div>
  );
}
