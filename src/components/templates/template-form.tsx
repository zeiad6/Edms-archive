import type { FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { Card } from "@/components/ui";
import {
  TEMPLATE_LIMITS,
  TEMPLATE_STATUSES,
  type DeptFolder,
  type Template,
  type TemplateFormValues,
} from "./template-types";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

interface TemplateFormProps {
  editing: Template | null;
  form: TemplateFormValues;
  saving: boolean;
  depts: DeptFolder[];
  folders: DeptFolder[];
  onChange: (patch: Partial<TemplateFormValues>) => void;
  onSubmit: (event: FormEvent) => void | Promise<void>;
  onCancel: () => void;
}

const inputClass = "min-h-[2.625rem] w-full rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground shadow-soft outline-none transition placeholder:text-muted-foreground/60 hover:border-primary/30 focus:border-primary/50 focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-60";

export function TemplateForm({
  editing,
  form,
  saving,
  depts,
  folders,
  onChange,
  onSubmit,
  onCancel,
}: TemplateFormProps) {
  useLang(); // re-render on language toggle
  return (
    <Card className="section-card card-sheen animate-rise">
      <h3 className="section-title mb-4">{editing ? t("تعديل القالب") : t("قالب جديد")}</h3>
      <form onSubmit={onSubmit} className="space-y-4" aria-busy={saving}>
        <div className="form-grid">
          <div className="space-y-1">
            <label htmlFor="template-name" className="text-xs font-medium text-muted-foreground">{t("اسم القالب *")}</label>
            <input
              id="template-name"
              required
              maxLength={TEMPLATE_LIMITS.name}
              disabled={saving}
              value={form.name}
              onChange={(event) => onChange({ name: event.target.value })}
              placeholder={t("مثال: عقد توريد")}
              className={inputClass}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="template-title-pattern" className="text-xs font-medium text-muted-foreground">{t("نمط العنوان")}</label>
            <input
              id="template-title-pattern"
              required
              maxLength={TEMPLATE_LIMITS.titlePattern}
              disabled={saving}
              value={form.titlePattern}
              onChange={(event) => onChange({ titlePattern: event.target.value })}
              placeholder="{{title}}"
              className={`${inputClass} font-mono`}
            />
            <p className="text-[11px] text-muted-foreground">{t("استخدم {a} و {b} كمتغيرات", { a: "{{title}}", b: "{{date}}" })}</p>
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="template-description" className="text-xs font-medium text-muted-foreground">{t("الوصف")}</label>
          <textarea
            id="template-description"
            value={form.description}
            maxLength={TEMPLATE_LIMITS.description}
            disabled={saving}
            onChange={(event) => onChange({ description: event.target.value })}
            rows={2}
            placeholder={t("وصف القالب ونطاق استخدامه...")}
            className="min-h-[5.5rem] w-full resize-y rounded-xl border border-border bg-card px-3 py-2 text-sm leading-7 text-foreground shadow-soft outline-none transition placeholder:text-muted-foreground/60 hover:border-primary/30 focus:border-primary/50 focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>
        <div className="form-grid">
          <div className="space-y-1">
            <label htmlFor="template-department" className="text-xs font-medium text-muted-foreground">{t("القسم الافتراضي")}</label>
            <select
              id="template-department"
              value={form.departmentId}
              disabled={saving}
              onChange={(event) => onChange({ departmentId: event.target.value })}
              className={`${inputClass} cursor-pointer`}
            >
              <option value="">{t("— غير محدد —")}</option>
              {depts.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="template-folder" className="text-xs font-medium text-muted-foreground">{t("المجلد الافتراضي")}</label>
            <select
              id="template-folder"
              value={form.folderId}
              disabled={saving}
              onChange={(event) => onChange({ folderId: event.target.value })}
              className={`${inputClass} cursor-pointer`}
            >
              <option value="">{t("— غير محدد —")}</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>{folder.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="template-doc-type" className="text-xs font-medium text-muted-foreground">{t("نوع المستند")}</label>
            <input
              id="template-doc-type"
              value={form.docType}
              maxLength={TEMPLATE_LIMITS.docType}
              disabled={saving}
              onChange={(event) => onChange({ docType: event.target.value })}
              placeholder={t("مثال: عقد")}
              className={inputClass}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="template-status" className="text-xs font-medium text-muted-foreground">{t("الحالة")}</label>
            <select
              id="template-status"
              value={form.status}
              disabled={saving}
              onChange={(event) => onChange({ status: event.target.value })}
              className={`${inputClass} cursor-pointer`}
            >
              {TEMPLATE_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(status === "active" ? "نشط" : status === "draft" ? "مسودة" : "مؤرشف")}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="template-tags" className="text-xs font-medium text-muted-foreground">{t("الوسوم (مفصولة بفواصل)")}</label>
          <input
            id="template-tags"
            value={form.defaultTags}
            maxLength={TEMPLATE_LIMITS.defaultTags}
            disabled={saving}
            onChange={(event) => onChange({ defaultTags: event.target.value })}
            placeholder={t("مثال: عقود,توريد,سنوي")}
            className={inputClass}
          />
        </div>
        <div className="toolbar justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-muted-foreground shadow-soft transition hover:bg-muted hover:text-foreground active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >{t("إلغاء")}</button>
          <button
            type="submit"
            disabled={saving || !form.name.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary/90 hover:shadow-card active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? t("جاري الحفظ...") : editing ? t("تحديث") : t("إنشاء")}
          </button>
        </div>
      </form>
    </Card>
  );
}
