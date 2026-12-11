import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { documents, type Document } from "@/db/schema";
import { getCurrentUser, canAccessDocument, resolveKey, logAudit } from "@/lib/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// JSON/base64 remains a compatibility fallback for download managers that
// replace application/pdf bodies. Compatible pdf.js clients use binary ranges.
const MAX_INLINE_PDF = 32 * 1024 * 1024;

type PreparedPdf = { doc: Document; filePath: string; size: number };

async function preparePdf(id: string): Promise<PreparedPdf | NextResponse> {
  const docId = Number(id);
  if (!Number.isInteger(docId) || docId <= 0) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  const user = await getCurrentUser();
  const [doc] = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
  if (!doc || doc.deletedAt) return NextResponse.json({ error: "Not Found" }, { status: 404 });
  if (!user || !canAccessDocument(user, doc)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (doc.mimeType !== "application/pdf") {
    return NextResponse.json({ error: "المعاينة المضمنة متاحة لملفات PDF فقط" }, { status: 415 });
  }
  try {
    const filePath = resolveKey(doc.storageKey);
    // Both HEAD and GET stat first: size errors and oversized base64 responses
    // are decided without reading the document into memory.
    const size = (await stat(filePath)).size;
    return { doc, filePath, size };
  } catch {
    return NextResponse.json({ error: "File Missing" }, { status: 404 });
  }
}

function baseHeaders(size: number): Record<string, string> {
  return {
    "Content-Type": "application/pdf",
    "Content-Length": String(size),
    "X-PDF-Size": String(size),
    "Accept-Ranges": "bytes",
    "Content-Disposition": "inline",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "frame-ancestors 'self'",
  };
}

export function parsePdfRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || size <= 0) return null;
  let start = match[1] ? Number.parseInt(match[1], 10) : 0;
  let end = match[2] ? Number.parseInt(match[2], 10) : size - 1;
  if (!match[1] && match[2]) {
    const suffixLength = Number.parseInt(match[2], 10);
    if (suffixLength <= 0) return null;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

async function auditView(doc: Document): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await logAudit({
    userId: user.id,
    userName: user.name,
    action: "document.view",
    entityType: "document",
    entityId: doc.id,
    details: `عرض: ${doc.title}`,
  });
}

export async function HEAD(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const prepared = await preparePdf(id);
  if (prepared instanceof NextResponse) return prepared;
  return new NextResponse(null, { status: 200, headers: baseHeaders(prepared.size) });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const prepared = await preparePdf(id);
  if (prepared instanceof NextResponse) return prepared;
  const { doc, filePath, size } = prepared;
  const rangeHeader = request.headers.get("range");
  const binary = new URL(request.url).searchParams.get("binary") === "1" ||
    rangeHeader !== null || request.headers.get("accept")?.includes("application/pdf") === true;

  if (binary) {
    if (rangeHeader) {
      const range = parsePdfRange(rangeHeader, size);
      if (!range) {
        return new NextResponse(null, {
          status: 416,
          headers: { ...baseHeaders(size), "Content-Range": `bytes */${size}`, "Content-Length": "0" },
        });
      }
      const length = range.end - range.start + 1;
      if (range.start === 0) await auditView(doc);
      const stream = Readable.toWeb(
        createReadStream(filePath, { start: range.start, end: range.end }),
      ) as ReadableStream<Uint8Array>;
      return new NextResponse(stream, {
        status: 206,
        headers: {
          ...baseHeaders(size),
          "Content-Length": String(length),
          "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
        },
      });
    }

    await auditView(doc);
    const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream<Uint8Array>;
    return new NextResponse(stream, { status: 200, headers: baseHeaders(size) });
  }

  if (size > MAX_INLINE_PDF) {
    return NextResponse.json(
      { error: "الملف كبير للمعاينة الاحتياطية — استخدم العرض الثنائي أو نزّله", tooLarge: true },
      { status: 413 },
    );
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch {
    return NextResponse.json({ error: "File Missing" }, { status: 404 });
  }
  await auditView(doc);
  return NextResponse.json({ data: bytes.toString("base64"), size });
}
