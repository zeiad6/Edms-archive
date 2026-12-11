import { describe, expect, it } from "vitest";
import {
  TEMPLATE_LIMITS,
  defaultForm,
  validateTemplateForm,
  type TemplateFormValues,
} from "@/components/templates/template-types";

function validForm(patch: Partial<TemplateFormValues> = {}): TemplateFormValues {
  return {
    ...defaultForm,
    name: "عقد توريد",
    departmentId: "10",
    folderId: "20",
    ...patch,
  };
}

describe("validateTemplateForm", () => {
  it("accepts valid IDs, lengths and every lifecycle status", () => {
    for (const status of ["draft", "active", "archived"]) {
      expect(validateTemplateForm(validForm({ status }))).toBeNull();
    }
  });

  it("rejects malformed and unsafe IDs", () => {
    expect(validateTemplateForm(validForm({ departmentId: "1.5" }))).toMatch("معرف");
    expect(validateTemplateForm(validForm({ folderId: "-2" }))).toMatch("معرف");
    expect(validateTemplateForm(validForm({ folderId: "9007199254740992" }))).toMatch("معرف");
  });

  it("enforces field lengths and a non-empty title pattern", () => {
    expect(validateTemplateForm(validForm({ name: "x".repeat(TEMPLATE_LIMITS.name + 1) }))).toMatch("160");
    expect(validateTemplateForm(validForm({ description: "x".repeat(TEMPLATE_LIMITS.description + 1) }))).toMatch("2000");
    expect(validateTemplateForm(validForm({ titlePattern: " " }))).toBe("نمط العنوان مطلوب");
  });

  it("rejects unknown lifecycle states", () => {
    expect(validateTemplateForm(validForm({ status: "published" }))).toBe("حالة غير صالحة");
  });

  it("validates the folder/department relationship", () => {
    const folders = [{ id: 20, name: "العقود", departmentId: 11 }];
    expect(validateTemplateForm(validForm(), folders)).toBe("المجلد لا ينتمي إلى القسم المحدد");
    expect(validateTemplateForm(validForm({ departmentId: "11" }), folders)).toBeNull();
    expect(validateTemplateForm(validForm({ folderId: "999" }), folders)).toBe("المجلد المحدد غير موجود");
  });
});
