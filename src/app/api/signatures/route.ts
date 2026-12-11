import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { db } from "@/db";
import { signatures, documents } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import { getCurrentUser, logAudit, canAccessDocument } from "@/lib/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_DATA_URL_SIZE = 2 * 1024 * 1024;

function validSignatureBytes(mime: string, bytes: Buffer): boolean {
  if (bytes.length === 0) return false;
  if (mime === "image/png") {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mime === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
}

interface SignatureWrite {
  documentId: number;
  userId: number;
  userName: string;
  label: string;
  mime: string;
  bytes: Buffer;
  operationToken: string;
}

interface SignatureOperation {
  fingerprint: string;
  expiresAt: number;
  promise: Promise<{ id: number; created: boolean }>;
}

const SIGNATURE_OPERATION_TTL_MS = 15 * 60 * 1000;
const MAX_SIGNATURE_OPERATIONS = 1000;
const signatureOperations = new Map<string, SignatureOperation>();

class SignatureOperationConflict extends Error {}

function pruneSignatureOperations() {
  const now = Date.now();
  for (const [key, entry] of signatureOperations) {
    if (entry.expiresAt <= now) signatureOperations.delete(key);
  }
  while (signatureOperations.size >= MAX_SIGNATURE_OPERATIONS) {
    const oldest = signatureOperations.keys().next().value;
    if (!oldest) break;
    signatureOperations.delete(oldest);
  }
}

/** A token identifies one user action; a new token always permits an identical new signature. */
async function persistSignature({ documentId, userId, userName, label, mime, bytes, operationToken }: SignatureWrite) {
  pruneSignatureOperations();
  const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
  const fingerprint = createHash("sha256").update(label).update(mime).update(bytes).digest("hex");
  const key = JSON.stringify([documentId, userId, operationToken]);
  const cached = signatureOperations.get(key);
  if (cached) {
    if (cached.fingerprint !== fingerprint) throw new SignatureOperationConflict();
    return cached.promise;
  }

  const operation = (async () => {
    const [row] = await db
      .insert(signatures)
      .values({ documentId, userId, label, dataUrl })
      .returning({ id: signatures.id });
    if (!row?.id) throw new Error("تعذر حفظ التوقيع");
    await logAudit({
      userId,
      userName,
      action: "signature.create",
      entityType: "document",
      entityId: documentId,
      details: `إضافة توقيع: ${label}`,
    });
    return { id: row.id, created: true };
  })();
  const entry = {
    fingerprint,
    expiresAt: Date.now() + SIGNATURE_OPERATION_TTL_MS,
    promise: operation,
  };
  signatureOperations.set(key, entry);
  try {
    return await operation;
  } catch (error) {
    if (signatureOperations.get(key) === entry) signatureOperations.delete(key);
    throw error;
  }
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "غير مصرّح" }, { status: 401 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "بيانات التوقيع غير صالحة" }, { status: 400 });
  }
  const documentId = Number(form.get("documentId"));
  const dataUrl = String(form.get("dataUrl") || "");
  const label = String(form.get("label") || "توقيع").trim().slice(0, 120) || "توقيع";
  const suppliedToken = String(form.get("clientToken") || "");
  if (suppliedToken && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suppliedToken)) {
    return NextResponse.json({ error: "رمز عملية التوقيع غير صالح" }, { status: 400 });
  }
  const operationToken = suppliedToken || randomUUID();

  if (!Number.isInteger(documentId) || documentId <= 0 || !dataUrl) {
    return NextResponse.json({ error: "بيانات ناقصة" }, { status: 400 });
  }
  if (dataUrl.length > MAX_DATA_URL_SIZE) {
    return NextResponse.json({ error: "حجم التوقيع يتجاوز الحد الأقصى 2 ميجابايت" }, { status: 400 });
  }

  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(dataUrl);
  const base64 = match?.[2].replace(/\s/g, "") ?? "";
  if (!match || !base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    return NextResponse.json({ error: "صيغة التوقيع غير صالحة — يُشترط صورة صالحة" }, { status: 400 });
  }
  const bytes = Buffer.from(base64, "base64");
  if (!validSignatureBytes(match[1].toLowerCase(), bytes)) {
    return NextResponse.json({ error: "محتوى الصورة لا يطابق صيغتها المعلنة" }, { status: 400 });
  }

  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!doc || doc.deletedAt) return NextResponse.json({ error: "المستند غير موجود" }, { status: 404 });
  if (!canAccessDocument(user, doc)) return NextResponse.json({ error: "ممنوع" }, { status: 403 });

  try {
    const result = await persistSignature({
      documentId,
      userId: user.id,
      userName: user.name,
      label,
      mime: match[1].toLowerCase(),
      bytes,
      operationToken,
    });
    return NextResponse.json({ id: result.id }, { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof SignatureOperationConflict) {
      return NextResponse.json({ error: "طلب توقيع مختلف يستخدم رمز العملية نفسه" }, { status: 409 });
    }
    return NextResponse.json({ error: "تعذر حفظ التوقيع" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "غير مصرّح" }, { status: 401 });

  const documentId = Number(request.nextUrl.searchParams.get("documentId"));
  if (!Number.isInteger(documentId) || documentId <= 0) {
    return NextResponse.json({ error: "معرف مستند صالح مطلوب" }, { status: 400 });
  }
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!doc || doc.deletedAt) return NextResponse.json({ error: "المستند غير موجود" }, { status: 404 });
  if (!canAccessDocument(user, doc)) return NextResponse.json({ error: "ممنوع" }, { status: 403 });

  const rows = await db
    .select({
      id: signatures.id,
      documentId: signatures.documentId,
      userId: signatures.userId,
      label: signatures.label,
      dataUrl: signatures.dataUrl,
      createdAt: signatures.createdAt,
    })
    .from(signatures)
    .where(eq(signatures.documentId, documentId))
    .orderBy(desc(signatures.createdAt));
  return NextResponse.json(rows);
}
