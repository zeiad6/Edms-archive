"use server";

import { revalidatePath } from "next/cache";
import { readFile } from "node:fs/promises";
import { db } from "@/db";
import { auditLogs, documents, documentVersions } from "@/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getCurrentUser, canAccessDocument, genKey, resolveKey, writeKey } from "@/lib/server";
import { can } from "@/lib/permissions";
import { createImageThumbnail } from "@/lib/thumbnails";
import { removeStoredKeys } from "@/lib/document-create";
import { runUploadOcr } from "@/lib/ocr-jobs";
import {
  MAX_DOCUMENT_FILE_SIZE,
  detectDocumentPageCount,
  inferVersionFileMetadata,
} from "@/lib/file-validation";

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

export async function restoreVersion(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) throw new Error("يجب تسجيل الدخول");

  const docId = Number(formData.get("documentId"));
  const versionId = Number(formData.get("versionId"));
  if (!docId || !versionId) throw new Error("بيانات غير صالحة");

  const [doc] = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
  if (!doc || doc.deletedAt) throw new Error("المستند غير موجود");
  if (!canAccessDocument(user, doc)) throw new Error("لا تملك صلاحية الوصول لهذا المستند");

  const canWrite = can(user, "documents.restore") || doc.uploadedById === user.id;
  if (!canWrite) throw new Error("لا تملك صلاحية استرجاع الإصدار");

  const [ver] = await db
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.id, versionId))
    .limit(1);
  if (!ver || ver.documentId !== docId) throw new Error("الإصدار غير موجود");

  // Version rows predate per-version MIME/ext/page metadata. Infer only from
  // the historical name/key; never reuse the current document's MIME for an
  // older payload. A future schema migration should persist these fields.
  const { ext, mime } = inferVersionFileMetadata(ver.originalName, ver.storageKey);
  const bytes = await readFile(resolveKey(ver.storageKey));
  if (bytes.length > MAX_DOCUMENT_FILE_SIZE) throw new Error("حجم الإصدار يتجاوز الحد المسموح");

  // Restore by copying the historical bytes into a new current version. The
  // historical key remains immutable and available for download/audit.
  const key = genKey(ext ?? "bin");
  const isImage = mime.startsWith("image/");
  let newThumbKey: string | null = null;
  try {
    await writeKey(key, bytes);
    if (isImage) newThumbKey = await createImageThumbnail(key);

    const now = new Date().toISOString();
    const next = await db.transaction(async (tx) => {
      const [current] = await tx
        .update(documents)
        .set({
          storageKey: key,
          originalName: ver.originalName,
          fileName: key.split("/").pop()!,
          mimeType: mime,
          fileExt: ext,
          fileSize: bytes.length,
          pageCount: detectDocumentPageCount(bytes, ext),
          contentText: contentTextAfterReplacement(doc),
          ocrText: null,
          ocrProcessed: 0,
          thumbKey: isImage ? newThumbKey : null,
          version: sql`${documents.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
        .returning({ version: documents.version });
      if (!current) throw new Error("المستند غير موجود");

      await tx.insert(documentVersions).values({
        documentId: docId,
        version: current.version,
        storageKey: key,
        originalName: ver.originalName,
        fileSize: bytes.length,
        note: `استرجاع الإصدار ${ver.version} كإصدار جديد`,
        uploadedById: user.id,
        createdAt: now,
      });
      await tx.insert(auditLogs).values({
        userId: user.id,
        userName: user.name,
        action: "document.restore",
        entityType: "document",
        entityId: docId,
        details: `استرجاع الإصدار ${ver.version} كإصدار ${current.version}: ${ver.originalName}`,
      });
      return current.version;
    });

    if (doc.thumbKey?.startsWith("thumbnails/") && doc.thumbKey !== newThumbKey) {
      await removeStoredKeys([doc.thumbKey]);
    }
    runUploadOcr(docId, key, { id: user.id, name: user.name }).catch((error) =>
      console.error("[version-restore] background OCR failed", error),
    );

    revalidatePath(`/documents/${docId}`);
    revalidatePath("/documents");
    return { ok: true as const, version: next };
  } catch (err) {
    await removeStoredKeys([key, newThumbKey]);
    throw err;
  }
}
