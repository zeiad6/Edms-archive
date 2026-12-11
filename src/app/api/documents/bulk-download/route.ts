import { NextRequest, NextResponse } from "next/server";
import { createReadStream, openSync, closeSync } from "node:fs";
// archiver v8 is ESM with named class exports. Static named import (NOT
// createRequire): createRequire compiles to a synchronous __turbopack_require__
// that only resolves modules in the same chunk — in packaged builds it throws
// "p is not a function". Static imports become async chunk loads and work.
import { ZipArchive } from "archiver";
import { getCurrentUser, loadAccessibleDocs, resolveKey, logAudit } from "@/lib/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/documents/bulk-download
 * Body: { ids: number[] }
 * Returns: ZIP stream with all selected documents (permission-gated).
 * Maximum 50 documents per request.
 */
export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  let body: { ids?: number[] };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "json مطلوب body" }, { status: 400 });
  }

  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    return NextResponse.json({ error: "اختر مستنداً واحداً على الأقل" }, { status: 400 });
  }
  if (ids.length > 50) {
    return NextResponse.json({ error: "الحد الأقصى 50 مستنداً للتحميل المجمع" }, { status: 400 });
  }

  // Fetch all requested documents
  // Permission gate — one shared helper so the rule cannot drift between the
  // export, download and bulk-action routes. Missing ids and forbidden ids are
  // both counted as `skipped`, so the response never reveals which ids exist.
  const { accessible, skipped, found } = await loadAccessibleDocs(user, ids, {
    excludeDeleted: true,
  });
  if (accessible.length === 0) {
    // No matching row at all is a 404; a row that exists but is not yours is a
    // 403. Both are decided from the one query the helper already ran.
    if (found === 0) {
      return NextResponse.json({ error: "لا توجد مستندات متطابقة" }, { status: 404 });
    }
    return NextResponse.json({ error: "ليس لديك صلاحية لتنزيل هذه المستندات" }, { status: 403 });
  }
  // Log audit for bulk download
  await logAudit({
    userId: user.id,
    userName: user.name,
    action: "document.bulk-download",
    entityType: "document",
    details: `تحميل مجمع: ${accessible.length} مستند${accessible.length === 1 ? "" : "ات"}${skipped > 0 ? ` (تم تخطي ${skipped} لعدم الصلاحية)` : ""}`,
  });

  // Stream the ZIP instead of buffering it in memory — large archives would
  // otherwise exhaust the server heap. Same pattern as api/backup/route.ts.
  const archive = new ZipArchive({ zlib: { level: 5 } });
  const stream = new (await import("node:stream")).PassThrough();

  archive.on("error", (error) => {
    stream.destroy(error);
  });
  archive.pipe(stream);
  // A client that disconnects before consuming the archive must not leave the
  // archiver queue writing entries into a dead stream (resource exhaustion).
  // After a fully written archive `abort()` is a no-op (already finalized).
  stream.once("close", () => archive.abort());

  const usedNames = new Set<string>();
  for (const doc of accessible) {
    try {
      const absPath = resolveKey(doc.storageKey);
      // Pre-flight open: skip locked/missing files instead of letting the
      // async read error destroy the whole archive (backup pattern).
      const fd = openSync(absPath, "r");
      closeSync(fd);
      const fileStream = createReadStream(absPath);
      // A file can disappear or become unreadable after the pre-flight open.
      // Fail the response explicitly rather than emitting a truncated valid-EOF ZIP.
      fileStream.on("error", (error) => stream.destroy(error));
      archive.append(fileStream, { name: uniqueZipName(doc, usedNames) });
    } catch (e) {
      // skip missing/locked files silently
      console.error("[bulk-download] file access failed:", e);
    }
  }

  // Return the consumed response stream immediately. Awaiting finalization here
  // leaves an unconsumed PassThrough paused once its high-water mark is filled.
  void archive.finalize().catch((error) => stream.destroy(error));

  return new NextResponse(stream as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="documents-bulk-${Date.now()}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}

/**
 * Build a safe, unique ZIP entry name for a document.
 * - Basename only: strips any directory components so a crafted originalName
 *   (`../../etc/passwd`, `C:\...`) can never escape the archive (zip-slip).
 * - Drops control chars and Windows-invalid chars, caps length.
 * - Disambiguates duplicate names with the document id.
 */
export function uniqueZipName(
  doc: { id: number; originalName: string; fileName: string },
  usedNames: Set<string>,
): string {
  const raw = doc.originalName || doc.fileName || `document-${doc.id}`;
  const base = raw.split(/[\\/]/).pop()?.trim() ?? "";
  const cleaned = base
    .replace(/\.\.+/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, "_")
    .replace(/[:*?"<>|]/g, "_")
    .slice(0, 200);
  const initial = cleaned || `document-${doc.id}`;
  const dot = initial.lastIndexOf(".");
  const ext = (dot > 0 ? initial.slice(dot) : "").slice(0, 50);
  const stem = dot > 0 ? initial.slice(0, dot) : initial;
  const foldedNames = new Set([...usedNames].map((name) => name.normalize("NFKC").toLowerCase()));

  let name = initial;
  let attempt = 0;
  while (foldedNames.has(name.normalize("NFKC").toLowerCase())) {
    attempt += 1;
    const suffix = attempt === 1 ? String(doc.id) : `${doc.id}-${attempt}`;
    const stemLength = Math.max(1, 200 - ext.length - suffix.length - 1);
    name = `${stem.slice(0, stemLength)}-${suffix}${ext}`;
  }
  usedNames.add(name);
  return name;
}
