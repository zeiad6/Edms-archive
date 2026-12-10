import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { auditLogs, documents, documentVersions } from "@/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getCurrentUser, canAccessDocument, writeKey, genKey } from "@/lib/server";
import { can } from "@/lib/permissions";
import { extFromName } from "@/lib/format";
import { createImageThumbnail } from "@/lib/thumbnails";
import { removeStoredKeys } from "@/lib/document-create";
import { runUploadOcr } from "@/lib/ocr-jobs";
import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  MAX_DOCUMENT_FILE_SIZE,
  detectDocumentPageCount,
  documentMimeFromExt,
  validateAndSanitizeDocumentBytes,
} from "@/lib/file-validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function contentTextAfterReplacement(doc: {
  description: string | null;
  contentText: string | null;
  ocrText: string | null;
}): string | null {
  if (doc.description) return doc.description;
  let base = (doc.contentText || "").trim();
  const previousOcr = (doc.ocrText || "").trim();
  if (previousOcr && base === previousOcr) base = "";
  else if (previousOcr && base.endsWith(`\n\n${previousOcr}`)) {
    base = base.slice(0, -(`\n\n${previousOcr}`).length).trim();
  }
  return base || null;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const docId = Number(id);
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "غير مصرّح" }, { status: 401 });

  const rows = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
  const doc = rows[0];
  if (!doc || doc.deletedAt) return NextResponse.json({ error: "غير موجود" }, { status: 404 });
  if (!canAccessDocument(user, doc)) {
    return NextResponse.json({ error: "ممنوع" }, { status: 403 });
  }

  const canWrite = can(user, "documents.update_all") || doc.uploadedById === user.id;
  if (!canWrite) return NextResponse.json({ error: "لا تملك صلاحية التعديل" }, { status: 403 });

  const form = await request.formData();
  const file = form.get("file") as File | null;
  const note = (form.get("note") as string) || null;
  if (!file) return NextResponse.json({ error: "لا يوجد ملف" }, { status: 400 });
  if (file.size > MAX_DOCUMENT_FILE_SIZE) {
    return NextResponse.json(
      { error: `حجم الملف يتجاوز الحد الأقصى ${MAX_DOCUMENT_FILE_SIZE / 1024 / 1024} ميجابايت` },
      { status: 413 },
    );
  }

  const ext = extFromName(file.name).toLowerCase();
  if (!ext || !ALLOWED_DOCUMENT_EXTENSIONS.has(ext)) {
    return NextResponse.json({ error: "نوع الملف غير مدعوم أو الامتداد مفقود" }, { status: 400 });
  }

  let bytes: Buffer = Buffer.from(await file.arrayBuffer());
  if (bytes.length > MAX_DOCUMENT_FILE_SIZE) {
    return NextResponse.json(
      { error: `حجم الملف يتجاوز الحد الأقصى ${MAX_DOCUMENT_FILE_SIZE / 1024 / 1024} ميجابايت` },
      { status: 413 },
    );
  }
  try {
    bytes = await validateAndSanitizeDocumentBytes(bytes, ext);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ملف غير صالح" },
      { status: 400 },
    );
  }

  const mime = documentMimeFromExt(ext);
  const isImage = mime.startsWith("image/");
  const key = genKey(ext);
  let newThumbKey: string | null = null;
  try {
    await writeKey(key, bytes);
    if (isImage) newThumbKey = await createImageThumbnail(key);

    const now = new Date().toISOString();
    const next = await db.transaction(async (tx) => {
      // The live-document update is the first write and therefore serializes
      // concurrent replacements. Its returned number is the one inserted into
      // document_versions, without relying on a schema uniqueness constraint.
      const [current] = await tx
        .update(documents)
        .set({
          storageKey: key,
          originalName: file.name,
          fileName: key.split("/").pop()!,
          mimeType: mime,
          fileExt: ext,
          fileSize: bytes.length,
          pageCount: detectDocumentPageCount(bytes, ext),
          contentText: contentTextAfterReplacement(doc),
          ocrText: null,
          ocrProcessed: 0,
          version: sql`${documents.version} + 1`,
          thumbKey: isImage ? newThumbKey : null,
          updatedAt: now,
        })
        .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
        .returning({ version: documents.version });
      if (!current) throw new Error("المستند غير موجود");

      await tx.insert(documentVersions).values({
        documentId: docId,
        version: current.version,
        storageKey: key,
        originalName: file.name,
        fileSize: bytes.length,
        note: note ?? `الإصدار ${current.version}`,
        uploadedById: user.id,
        createdAt: now,
      });
      await tx.insert(auditLogs).values({
        userId: user.id,
        userName: user.name,
        action: "document.version",
        entityType: "document",
        entityId: docId,
        details: `إضافة الإصدار ${current.version}: ${file.name}`,
      });
      return current.version;
    });

    if (doc.thumbKey?.startsWith("thumbnails/") && doc.thumbKey !== newThumbKey) {
      await removeStoredKeys([doc.thumbKey]);
    }
    runUploadOcr(docId, key, { id: user.id, name: user.name }).catch((error) =>
      console.error("[version] background OCR failed", error),
    );
    return NextResponse.json({ ok: true, version: next });
  } catch (err) {
    await removeStoredKeys([key, newThumbKey]);
    console.error("Failed to create document version", err);
    if (err instanceof Error && err.message === "المستند غير موجود") {
      return NextResponse.json({ error: "غير موجود" }, { status: 404 });
    }
    return NextResponse.json({ error: "فشل حفظ الإصدار" }, { status: 500 });
  }
}
