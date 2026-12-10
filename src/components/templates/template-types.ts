export const TEMPLATE_STATUSES = ["draft", "active", "archived"] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];

export const TEMPLATE_LIMITS = {
  name: 160,
  description: 2000,
  titlePattern: 500,
  docType: 160,
  defaultTags: 2000,
} as const;

export interface Template {
  id: number;
  name: string;
  description: string | null;
  titlePattern: string;
  departmentId: number | null;
  folderId: number | null;
  docType: string | null;
  defaultTags: string | null;
  status: TemplateStatus;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeptFolder {
  id: number;
  name: string;
  departmentId?: number | null;
}

export interface TemplateFormValues {
  name: string;
  description: string;
  titlePattern: string;
  departmentId: string;
  folderId: string;
  docType: string;
  defaultTags: string;
  status: string;
}

export const defaultForm: TemplateFormValues = {
  name: "",
  description: "",
  titlePattern: "{{title}}",
  departmentId: "",
  folderId: "",
  docType: "",
  defaultTags: "",
  status: "active",
};

function validIdString(value: string): boolean {
  if (value === "") return true;
  if (!/^[1-9]\d*$/.test(value)) return false;
  return Number.isSafeInteger(Number(value));
}

/** Shared client/server validation for complete template values. */
export function validateTemplateForm(
  form: TemplateFormValues,
  folders?: DeptFolder[],
): string | null {
  const name = form.name.trim();
  if (!name) return "اسم القالب مطلوب";
  if (name.length > TEMPLATE_LIMITS.name) return "اسم القالب يتجاوز الحد المسموح (160 حرفاً)";
  if (form.description.length > TEMPLATE_LIMITS.description) return "وصف القالب يتجاوز الحد المسموح (2000 حرف)";
  if (!form.titlePattern.trim()) return "نمط العنوان مطلوب";
  if (form.titlePattern.length > TEMPLATE_LIMITS.titlePattern) return "نمط العنوان يتجاوز الحد المسموح (500 حرف)";
  if (form.docType.length > TEMPLATE_LIMITS.docType) return "نوع المستند يتجاوز الحد المسموح (160 حرفاً)";
  if (form.defaultTags.length > TEMPLATE_LIMITS.defaultTags) return "الوسوم الافتراضية تتجاوز الحد المسموح (2000 حرف)";
  if (!validIdString(form.departmentId) || !validIdString(form.folderId)) return "معرف القسم أو المجلد غير صالح";
  if (!TEMPLATE_STATUSES.includes(form.status as TemplateStatus)) return "حالة غير صالحة";

  if (folders && form.folderId) {
    const folder = folders.find((item) => item.id === Number(form.folderId));
    if (!folder) return "المجلد المحدد غير موجود";
    if (
      folder.departmentId !== null &&
      folder.departmentId !== undefined &&
      Number(form.departmentId) !== folder.departmentId
    ) {
      return "المجلد لا ينتمي إلى القسم المحدد";
    }
  }

  return null;
}

export function isTemplate(value: unknown): value is Template {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  const nullableString = (input: unknown) => input === null || typeof input === "string";
  const nullableId = (input: unknown) => input === null || (typeof input === "number" && Number.isSafeInteger(input) && input > 0);
  return (
    typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0 &&
    typeof item.name === "string" &&
    nullableString(item.description) &&
    typeof item.titlePattern === "string" &&
    nullableId(item.departmentId) &&
    nullableId(item.folderId) &&
    nullableString(item.docType) &&
    nullableString(item.defaultTags) &&
    typeof item.status === "string" && TEMPLATE_STATUSES.includes(item.status as TemplateStatus) &&
    typeof item.sortOrder === "number" && Number.isSafeInteger(item.sortOrder) &&
    typeof item.createdAt === "string" &&
    typeof item.updatedAt === "string"
  );
}

export function isTemplateList(value: unknown): value is Template[] {
  return Array.isArray(value) && value.every(isTemplate);
}

export function isDeptFolderList(value: unknown): value is DeptFolder[] {
  return Array.isArray(value) && value.every((item) => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Record<string, unknown>;
    return (
      typeof candidate.id === "number" && Number.isSafeInteger(candidate.id) && candidate.id > 0 &&
      typeof candidate.name === "string" &&
      (candidate.departmentId === undefined || candidate.departmentId === null ||
        (typeof candidate.departmentId === "number" && Number.isSafeInteger(candidate.departmentId) && candidate.departmentId > 0))
    );
  });
}
