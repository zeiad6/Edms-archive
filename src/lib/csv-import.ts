// Client-safe CSV types, parser, field definitions and column-mapping helpers.
// Database lookups live in the server-only import module under app/import/csv.

export const MAX_CSV_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_CSV_ROWS = 5000;

export type Step = "upload" | "preview" | "done";

export interface CsvRow {
  [col: string]: string;
}

export interface FieldOption {
  key: string;
  label: string;
  required: boolean;
  hint: string;
}

export interface ImportResult {
  row: number;
  success: boolean;
  title?: string;
  error?: string;
}

export interface ApiResponse {
  total: number;
  imported: number;
  failed: number;
  results: ImportResult[];
}

export class CsvParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvParseError";
  }
}

/**
 * Parse RFC 4180-style CSV without splitting records on newlines inside quoted
 * fields. Unquoted values retain the wizard's historic trim behaviour; quoted
 * values are preserved verbatim (apart from escaped-quote decoding).
 */
export function parseCsv(text: string): { headers: string[]; rows: CsvRow[] } {
  if (typeof text !== "string") throw new CsvParseError("تعذّر قراءة محتوى CSV");
  if (text.length > MAX_CSV_FILE_BYTES) {
    throw new CsvParseError("حجم ملف CSV يتجاوز الحد المسموح (5 ميغابايت)");
  }

  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let inQuotes = false;
  let quoteClosed = false;

  const pushField = () => {
    fields.push(quoted ? field : field.trim());
    field = "";
    quoted = false;
    quoteClosed = false;
  };

  const pushRecord = () => {
    pushField();
    // Ignore physically blank lines, but never blank lines contained in quotes.
    if (fields.length > 1 || fields.some((value) => value.length > 0)) {
      records.push(fields);
    }
    fields = [];
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];

    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (quoteClosed) {
      if (ch === ",") {
        pushField();
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && source[i + 1] === "\n") i++;
        pushRecord();
        continue;
      }
      // Permit whitespace between a closing quote and the delimiter.
      if (ch === " " || ch === "\t") continue;
      throw new CsvParseError("يوجد نص غير صالح بعد علامة الاقتباس");
    }

    if (ch === '"') {
      if (field.trim().length > 0) {
        throw new CsvParseError("علامة اقتباس غير صالحة في ملف CSV");
      }
      field = "";
      quoted = true;
      inQuotes = true;
    } else if (ch === ",") {
      pushField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      pushRecord();
    } else {
      field += ch;
    }
  }

  if (inQuotes) throw new CsvParseError("هناك علامة اقتباس غير مغلقة في ملف CSV");
  if (field.length > 0 || fields.length > 0 || quoted || quoteClosed) pushRecord();

  if (records.length === 0) return { headers: [], rows: [] };

  const headers = records[0].map((header) => header.trim());
  if (headers.length === 0 || headers.every((header) => !header)) {
    return { headers: [], rows: [] };
  }
  if (headers.some((header) => !header)) {
    throw new CsvParseError("لا يمكن أن تحتوي ترويسة CSV على عمود بلا اسم");
  }

  const seenHeaders = new Map<string, string>();
  for (const header of headers) {
    const normalized = header.toLowerCase();
    if (seenHeaders.has(normalized)) {
      throw new CsvParseError(`اسم العمود مكرر: ${header}`);
    }
    seenHeaders.set(normalized, header);
  }

  const rows: CsvRow[] = [];
  for (const values of records.slice(1)) {
    if (values.every((value) => !value)) continue;
    if (values.length > headers.length) {
      throw new CsvParseError("أحد السجلات يحتوي على أعمدة أكثر من الترويسة");
    }
    if (rows.length >= MAX_CSV_ROWS) {
      throw new CsvParseError("الحد الأقصى 5000 سجل في المرة الواحدة");
    }

    const row: CsvRow = {};
    headers.forEach((header, index) => {
      row[header] = values[index] ?? "";
    });
    rows.push(row);
  }

  return { headers, rows };
}

// Field definitions
export const FIELDS: FieldOption[] = [
  { key: "title", label: "العنوان", required: true, hint: "عنوان المستند" },
  { key: "description", label: "الوصف", required: false, hint: "وصف الملف" },
  { key: "docNumber", label: "رقم المستند", required: false, hint: "رقم الملف" },
  { key: "docType", label: "التصنيف", required: false, hint: "نوع المستند (مثل: عقد، فاتورة)" },
  { key: "department", label: "القسم", required: false, hint: "اسم القسم" },
  { key: "folder", label: "المجلد", required: false, hint: "اسم المجلد" },
  { key: "status", label: "الحالة", required: false, hint: "draft / pending_review / active / archived" },
  { key: "confidential", label: "سري", required: false, hint: "yes / no" },
  { key: "tags", label: "الوسوم", required: false, hint: "مفصولة بفاصلة أو |" },
  { key: "docDate", label: "التاريخ", required: false, hint: "YYYY-MM-DD" },
];

// Auto-detect column mapping
export function guessMapping(headers: string[]): Record<string, string> {
  const known: [string, string[]][] = [
    ["title", ["title", "عنوان", "name", "اسم", "subject", "موضوع"]],
    ["description", ["description", "وصف", "desc", "ملاحظات", "notes", "details", "تفاصيل"]],
    ["docNumber", ["doc_number", "docnumber", "doc num", "رقم", "number", "رقم المستند", "document number", "ref"]],
    ["docType", ["doc_type", "doctype", "type", "نوع", "تصنيف", "document type", "category"]],
    ["department", ["department", "قسم", "dept", "ادارة", "إدارة", "جهة"]],
    ["folder", ["folder", "مجلد", "مجموعة", "group"]],
    ["status", ["status", "حالة", "وضع"]],
    ["confidential", ["confidential", "سري", "سرية", "sensitive", "classification"]],
    ["tags", ["tags", "tag", "وسوم", "وسم", "الكلمات المفتاحية", "keywords"]],
    ["docDate", ["doc_date", "docdate", "date", "تاريخ", "التاريخ", "document date", "doc date"]],
  ];

  const mapping: Record<string, string> = {};
  for (const header of headers) {
    const hl = header.toLowerCase().trim();
    for (const [field, aliases] of known) {
      if (aliases.includes(hl) || aliases.some((a) => hl.includes(a))) {
        mapping[field] = header;
        break;
      }
    }
  }
  if (!mapping.title && headers.length > 0) mapping.title = headers[0];
  return mapping;
}
