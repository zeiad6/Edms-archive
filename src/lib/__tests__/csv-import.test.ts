import { describe, expect, it } from "vitest";
import {
  MAX_CSV_ROWS,
  parseCsv,
} from "@/lib/csv-import";

describe("parseCsv", () => {
  it("parses quoted multiline records and escaped quotes without splitting rows", () => {
    const result = parseCsv(
      'title,description,notes\r\n"Contract","first line\r\nsecond ""quoted"" line","  keep me  "\r\n"Next","plain","done"',
    );

    expect(result.headers).toEqual(["title", "description", "notes"]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({
      title: "Contract",
      description: 'first line\r\nsecond "quoted" line',
      notes: "  keep me  ",
    });
    expect(result.rows[1].title).toBe("Next");
  });

  it("removes a UTF-8 BOM from the first header", () => {
    const result = parseCsv('\ufefftitle,department\n"مستند","تقنية"');
    expect(result.headers).toEqual(["title", "department"]);
    expect(result.rows[0]).toEqual({ title: "مستند", department: "تقنية" });
  });

  it("rejects duplicate headers instead of silently overwriting columns", () => {
    expect(() => parseCsv("Title,title\nfirst,second")).toThrow("اسم العمود مكرر");
  });

  it("rejects unclosed quotes and text after a closing quote", () => {
    expect(() => parseCsv('title\n"unclosed')).toThrow("علامة اقتباس غير مغلقة");
    expect(() => parseCsv('title\n"closed"unexpected')).toThrow("بعد علامة الاقتباس");
  });

  it("accepts exactly 5,000 records and rejects record 5,001", () => {
    const atLimit = `title\n${Array.from({ length: MAX_CSV_ROWS }, (_, index) => `row-${index}`).join("\n")}`;
    expect(parseCsv(atLimit).rows).toHaveLength(MAX_CSV_ROWS);

    const overLimit = `${atLimit}\noverflow`;
    expect(() => parseCsv(overLimit)).toThrow("الحد الأقصى 5000 سجل");
  });
});
