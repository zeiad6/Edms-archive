// @vitest-environment node
// Regression: the next version number was computed from a `documents` row
// read before several awaits, so concurrent uploads to the same document all
// got the same number (three uploads -> versions 2, 2, 2).
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { User } from "@/db/schema";

const state = vi.hoisted(() => ({ user: null as User | null }));

vi.mock("@/lib/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server")>();
  return { ...actual, getCurrentUser: async () => state.user };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/thumbnails", () => ({
  createImageThumbnail: vi.fn(async () => null),
}));
vi.mock("@/lib/ocr-jobs", () => ({
  runUploadOcr: vi.fn(async () => {}),
}));

const root = mkdtempSync(path.join(tmpdir(), "edms-versions-"));

beforeAll(async () => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_DATA_DIR", root);
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  const { ensureSeeded } = await import("@/lib/seed");
  await ensureSeeded();
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("POST /api/documents/[id]/versions", () => {
  it("gives concurrent uploads distinct, consecutive version numbers", async () => {
    const { ensureSeeded } = await import("@/lib/seed");
    await ensureSeeded();
    const { db } = await import("@/db");
    const { users, documents, documentVersions } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { genKey, writeKey } = await import("@/lib/server");
    const { insertDocumentWithFirstVersion } = await import("@/lib/document-create");
    const { POST } = await import("../route");

    [state.user] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const userId = state.user!.id;
    const key = genKey("txt");
    await writeKey(key, Buffer.from("v1"));
    const docId = await insertDocumentWithFirstVersion({
      doc: { title: "عقد", storageKey: key, originalName: "a.txt", fileName: "a.txt", mimeType: "text/plain", fileSize: 2, uploadedById: userId },
      versionNote: "أولى",
      audit: { userId, userName: null, action: "document.upload", details: "x" },
      writtenKeys: [key],
    });

    const upload = (name: string) => {
      const form = new FormData();
      form.append("file", new File(["v"], name, { type: "text/plain" }));
      const req = new NextRequest(`http://localhost/api/documents/${docId}/versions`, { method: "POST", body: form });
      return POST(req, { params: Promise.resolve({ id: String(docId) }) });
    };
    const responses = await Promise.all([upload("b.txt"), upload("c.txt"), upload("d.txt")]);

    const bodies = await Promise.all(responses.map((r) => r.json()));
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(bodies.map((b) => b.version).sort()).toEqual([2, 3, 4]);

    const versions = await db
      .select({ v: documentVersions.version, note: documentVersions.note })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, docId));
    expect(versions.map((r) => r.v).sort()).toEqual([1, 2, 3, 4]);
    expect(versions.filter((r) => r.v > 1).every((r) => r.note === `الإصدار ${r.v}`)).toBe(true);

    const [doc] = await db.select({ version: documents.version }).from(documents).where(eq(documents.id, docId));
    expect(doc.version).toBe(4);
  });

  it("validates replacements, updates metadata, restores into a new version, and uses historical MIME", async () => {
    const { db } = await import("@/db");
    const { users, documents, documentVersions } = await import("@/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { genKey, writeKey, resolveKey } = await import("@/lib/server");
    const { insertDocumentWithFirstVersion } = await import("@/lib/document-create");
    const { POST } = await import("../route");
    const { GET: downloadVersion } = await import("../[versionId]/file/route");
    const { restoreVersion } = await import("@/actions/versions");
    const { runUploadOcr } = await import("@/lib/ocr-jobs");

    [state.user] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const userId = state.user!.id;
    const key = genKey("txt");
    await writeKey(key, Buffer.from("historical text"));
    const docId = await insertDocumentWithFirstVersion({
      doc: {
        title: "سجل الإصدارات",
        description: "الوصف الأصلي",
        storageKey: key,
        originalName: "original.txt",
        fileName: "original.txt",
        mimeType: "text/plain",
        fileExt: "txt",
        fileSize: 15,
        contentText: "old OCR",
        ocrText: "old OCR",
        ocrProcessed: 1,
        thumbKey: "thumbnails/legacy/old.jpg",
        uploadedById: userId,
      },
      versionNote: "أولى",
      audit: { userId, userName: null, action: "document.upload", details: "x" },
      writtenKeys: [key],
    });
    const storageRoot = path.join(root, "storage");
    const filesBeforeReject = readdirSync(storageRoot, { recursive: true }).sort();
    const upload = (contents: string, name: string) => {
      const form = new FormData();
      form.append("file", new File([contents], name));
      const req = new NextRequest(`http://localhost/api/documents/${docId}/versions`, {
        method: "POST",
        body: form,
      });
      return POST(req, { params: Promise.resolve({ id: String(docId) }) });
    };

    const rejected = await upload("MZ-not-a-pdf", "fake.pdf");
    expect(rejected.status).toBe(400);
    expect(readdirSync(storageRoot, { recursive: true }).sort()).toEqual(filesBeforeReject);
    expect(await db.select().from(documentVersions).where(eq(documentVersions.documentId, docId))).toHaveLength(1);

    const dirtySvg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>evil()</script><rect width="1" height="1" /></svg>`;
    const svgResponse = await upload(dirtySvg, "current.svg");
    expect(svgResponse.status).toBe(200);
    const [svgDoc] = await db.select().from(documents).where(eq(documents.id, docId));
    const sanitizedSvg = readFileSync(resolveKey(svgDoc.storageKey), "utf8");
    expect(svgDoc.mimeType).toBe("image/svg+xml");
    expect(sanitizedSvg).not.toContain("<script");
    expect(sanitizedSvg).not.toContain("onload=");

    const pdf = "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Page >> endobj";
    const replaced = await upload(pdf, "current.pdf");
    expect(replaced.status).toBe(200);
    const [current] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(current).toMatchObject({
      version: 3,
      mimeType: "application/pdf",
      fileExt: "pdf",
      pageCount: 2,
      ocrText: null,
      ocrProcessed: 0,
      contentText: "الوصف الأصلي",
      thumbKey: null,
    });
    expect(runUploadOcr).toHaveBeenCalledWith(docId, current.storageKey, expect.objectContaining({ id: userId }));

    const [firstVersion] = await db.select().from(documentVersions).where(and(
      eq(documentVersions.documentId, docId),
      eq(documentVersions.version, 1),
    )).limit(1);
    const historical = await downloadVersion(
      new NextRequest(`http://localhost/api/documents/${docId}/versions/${firstVersion.id}/file`),
      { params: Promise.resolve({ id: String(docId), versionId: String(firstVersion.id) }) },
    );
    expect(historical.status).toBe(200);
    expect(historical.headers.get("content-type")).toBe("text/plain");
    expect(await historical.text()).toBe("historical text");

    const restoreForm = new FormData();
    restoreForm.set("documentId", String(docId));
    restoreForm.set("versionId", String(firstVersion.id));
    const restored = await restoreVersion(restoreForm);
    expect(restored).toMatchObject({ ok: true, version: 4 });
    const [afterRestore] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(afterRestore).toMatchObject({
      version: 4,
      mimeType: "text/plain",
      fileExt: "txt",
      pageCount: 1,
      ocrProcessed: 0,
      thumbKey: null,
    });
    expect(afterRestore.storageKey).not.toBe(key);
    expect(afterRestore.storageKey).not.toBe(current.storageKey);
    const allVersions = await db.select().from(documentVersions).where(eq(documentVersions.documentId, docId));
    expect(allVersions.map((version) => version.version).sort()).toEqual([1, 2, 3, 4]);
    expect(allVersions.find((version) => version.version === 4)?.storageKey).toBe(afterRestore.storageKey);

    await db.update(documents).set({ deletedAt: new Date().toISOString() }).where(eq(documents.id, docId));
    const deletedDownload = await downloadVersion(
      new NextRequest(`http://localhost/api/documents/${docId}/versions/${firstVersion.id}/file`),
      { params: Promise.resolve({ id: String(docId), versionId: String(firstVersion.id) }) },
    );
    expect(deletedDownload.status).toBe(404);
    expect((await upload("live text", "deleted.txt")).status).toBe(404);
    await expect(restoreVersion(restoreForm)).rejects.toThrow("المستند غير موجود");
  });
});
