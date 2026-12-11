// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

vi.mock("@/lib/document-text", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/document-text")>();
  return { ...actual, extractDocumentText: vi.fn(async () => "نص عربي English OCR") };
});

const root = mkdtempSync(path.join(tmpdir(), "edms-ocr-durable-"));

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function setup() {
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  const { ensureSeeded } = await import("@/lib/seed");
  await ensureSeeded();
  const { db } = await import("@/db");
  const schema = await import("@/db/schema");
  const server = await import("@/lib/server");
  const [admin] = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).limit(1);
  return { db, schema, server, admin };
}

async function createDocument(
  context: Awaited<ReturnType<typeof setup>>,
  extension = "txt",
): Promise<{ id: number; key: string }> {
  const key = context.server.genKey(extension);
  await context.server.writeKey(key, Buffer.from("plain text"));
  const [doc] = await context.db.insert(context.schema.documents).values({
    title: "مستند اختبار OCR",
    storageKey: key,
    originalName: `scan.${extension}`,
    fileName: key.split("/").pop()!,
    mimeType: extension === "pdf" ? "application/pdf" : "text/plain",
    fileSize: 10,
    uploadedById: context.admin.id,
    ocrProcessed: 0,
  }).returning({ id: context.schema.documents.id });
  return { id: doc.id, key };
}

beforeEach(async () => {
  const context = await setup();
  await context.db.delete(context.schema.documents);
  const { extractDocumentText } = await import("@/lib/document-text");
  vi.mocked(extractDocumentText).mockReset();
  vi.mocked(extractDocumentText).mockResolvedValue("نص عربي English OCR");
});

describe("durable OCR jobs", () => {
  it("coalesces callers into one terminal state and one extraction", async () => {
    const context = await setup();
    const { runUploadOcr } = await import("@/lib/ocr-jobs");
    const { extractDocumentText } = await import("@/lib/document-text");
    const doc = await createDocument(context);

    await Promise.all([
      runUploadOcr(doc.id, doc.key, context.admin),
      runUploadOcr(doc.id, doc.key, context.admin),
    ]);

    expect(extractDocumentText).toHaveBeenCalledTimes(1);
    const [job] = await context.db.select().from(context.schema.ocrJobs);
    expect(job).toMatchObject({ status: "done", attempts: 1, leaseOwner: null, lastError: null });
    const [stored] = await context.db.select().from(context.schema.documents);
    expect(stored.ocrProcessed).toBe(1);
    expect(stored.ocrText).toContain("English OCR");
  });

  it("recovers an expired running lease without reading audit actions", async () => {
    const context = await setup();
    const { resumePendingOcr } = await import("@/lib/ocr-jobs");
    const doc = await createDocument(context);
    await context.db.insert(context.schema.ocrJobs).values({
      documentId: doc.id,
      storageKey: doc.key,
      status: "running",
      attempts: 0,
      leaseOwner: "dead-worker",
      leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    });

    expect(await resumePendingOcr()).toBe(1);
    const [job] = await context.db.select().from(context.schema.ocrJobs);
    expect(job.status).toBe("done");
    expect(job.attempts).toBe(1);
    expect(job.leaseOwner).toBeNull();
  });

  it("never applies OCR extracted for an old storage key", async () => {
    const context = await setup();
    const { runUploadOcr } = await import("@/lib/ocr-jobs");
    const { extractDocumentText } = await import("@/lib/document-text");
    const { eq } = await import("drizzle-orm");
    const oldDoc = await createDocument(context);
    const newKey = context.server.genKey("txt");
    await context.server.writeKey(newKey, Buffer.from("replacement"));
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(extractDocumentText).mockImplementationOnce(async () => {
      markStarted();
      await gate;
      return "STALE OCR يجب ألا يُحفظ";
    });

    const running = runUploadOcr(oldDoc.id, oldDoc.key, context.admin);
    await started;
    await context.db.update(context.schema.documents)
      .set({ storageKey: newKey, ocrProcessed: 0 })
      .where(eq(context.schema.documents.id, oldDoc.id));
    release();
    await running;

    const [stored] = await context.db.select().from(context.schema.documents);
    expect(stored.storageKey).toBe(newKey);
    expect(stored.ocrText).toBeNull();
    expect(stored.ocrProcessed).toBe(0);
    const [oldJob] = await context.db.select().from(context.schema.ocrJobs);
    expect(oldJob.status).toBe("done");
    expect(oldJob.lastError).toContain("تغيّرت");

    await runUploadOcr(oldDoc.id, newKey, context.admin);
    const [current] = await context.db.select().from(context.schema.documents);
    expect(current.ocrText).toBe("نص عربي English OCR");
    expect(current.ocrProcessed).toBe(1);
  });

  it("rolls back document text if the lease was finalized by another worker", async () => {
    const context = await setup();
    const { runUploadOcr } = await import("@/lib/ocr-jobs");
    const { extractDocumentText } = await import("@/lib/document-text");
    const { eq } = await import("drizzle-orm");
    const doc = await createDocument(context);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(extractDocumentText).mockImplementationOnce(async () => {
      markStarted();
      await gate;
      return "lost lease text";
    });

    const running = runUploadOcr(doc.id, doc.key, context.admin);
    await started;
    await context.db.update(context.schema.ocrJobs)
      .set({ status: "done", leaseOwner: null, leaseExpiresAt: null })
      .where(eq(context.schema.ocrJobs.documentId, doc.id));
    release();
    await expect(running).rejects.toThrow("انتهت ملكية");

    const [stored] = await context.db.select().from(context.schema.documents);
    expect(stored.ocrProcessed).toBe(0);
    expect(stored.ocrText).toBeNull();
  });

  it("bounds retries and stores the terminal error", async () => {
    const context = await setup();
    const { runUploadOcr, OCR_MAX_ATTEMPTS } = await import("@/lib/ocr-jobs");
    const { extractDocumentText } = await import("@/lib/document-text");
    const doc = await createDocument(context);
    vi.mocked(extractDocumentText).mockRejectedValue(new Error("engine unavailable"));

    for (let attempt = 0; attempt < OCR_MAX_ATTEMPTS; attempt++) {
      await expect(runUploadOcr(doc.id, doc.key, context.admin)).rejects.toThrow("engine unavailable");
    }
    await runUploadOcr(doc.id, doc.key, context.admin);

    expect(extractDocumentText).toHaveBeenCalledTimes(OCR_MAX_ATTEMPTS);
    const [job] = await context.db.select().from(context.schema.ocrJobs);
    expect(job).toMatchObject({ status: "failed", attempts: OCR_MAX_ATTEMPTS, lastError: "engine unavailable" });
    const [stored] = await context.db.select().from(context.schema.documents);
    expect(stored.ocrProcessed).toBe(-1);
  });
});
