import { randomUUID } from "node:crypto";
import { and, eq, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { documents, ocrJobs, type OcrJob } from "@/db/schema";
import { logAudit, resolveKey } from "@/lib/server";
import { extractDocumentText, UnsupportedDocumentFormatError } from "@/lib/document-text";

export const OCR_MAX_ATTEMPTS = 3;
export const OCR_LEASE_MS = 120_000;
const OCR_CONCURRENCY = 2;
const STALE_JOB_MESSAGE = "تم تجاهل المهمة لأن نسخة المستند الحالية تغيّرت أو لم تعد متاحة";

type OcrActor = { id: number | null; name: string | null };
type ClaimedOcrJob = OcrJob & { leaseOwner: string };
type FinalState = "done" | "pending" | "failed" | "stale" | "lost";

/** Merge OCR without discarding a legacy description stored in content_text. */
export function mergeContentAndOcrText(
  existingDescription: string | null | undefined,
  existingContentText: string | null | undefined,
  extractedOcrText: string,
): string | null {
  const cleanOcr = extractedOcrText.trim();
  const baseDesc = (existingDescription || existingContentText || "").trim();
  if (!cleanOcr) return baseDesc || null;
  if (!baseDesc || baseDesc === cleanOcr || cleanOcr.includes(baseDesc)) return cleanOcr;
  if (baseDesc.includes(cleanOcr)) return baseDesc;
  return `${baseDesc}\n\n${cleanOcr}`;
}

let activeOcr = 0;
const ocrWaiters: Array<() => void> = [];

async function acquireOcrSlot(): Promise<void> {
  if (activeOcr >= OCR_CONCURRENCY) {
    await new Promise<void>((resolve) => ocrWaiters.push(resolve));
  }
  activeOcr++;
}

function releaseOcrSlot(): void {
  activeOcr = Math.max(0, activeOcr - 1);
  ocrWaiters.shift()?.();
}

async function enqueueOcrJob(documentId: number, storageKey: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insert(ocrJobs)
    .values({ documentId, storageKey, status: "pending", createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: [ocrJobs.documentId, ocrJobs.storageKey] });
}

function expiredLeaseCondition(now: string) {
  return or(sql`${ocrJobs.leaseExpiresAt} IS NULL`, sql`${ocrJobs.leaseExpiresAt} <= ${now}`);
}

async function markExhaustedLeaseFailed(job: OcrJob, now: string): Promise<boolean> {
  const message = `بلغت مهمة OCR الحد الأقصى للمحاولات (${OCR_MAX_ATTEMPTS})`;
  return db.transaction(async (tx) => {
    const finalized = await tx
      .update(ocrJobs)
      .set({
        status: "failed",
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: message,
        updatedAt: now,
      })
      .where(and(
        eq(ocrJobs.id, job.id),
        sql`${ocrJobs.attempts} >= ${OCR_MAX_ATTEMPTS}`,
        or(
          eq(ocrJobs.status, "pending"),
          and(eq(ocrJobs.status, "running"), expiredLeaseCondition(now)),
        ),
      ))
      .returning({ id: ocrJobs.id });
    if (finalized.length !== 1) return false;
    await tx
      .update(documents)
      .set({ ocrProcessed: -1 })
      .where(and(eq(documents.id, job.documentId), eq(documents.storageKey, job.storageKey)));
    return true;
  });
}

/** Atomically claims pending work or a genuinely expired lease. */
async function claimOcrJob(documentId: number, storageKey: string): Promise<ClaimedOcrJob | null> {
  const [job] = await db
    .select()
    .from(ocrJobs)
    .where(and(eq(ocrJobs.documentId, documentId), eq(ocrJobs.storageKey, storageKey)))
    .limit(1);
  if (!job || job.status === "done" || job.status === "failed") return null;

  const now = new Date().toISOString();
  const recoverable = job.status === "pending" ||
    (job.status === "running" && (!job.leaseExpiresAt || job.leaseExpiresAt <= now));
  if (!recoverable) return null;
  if (job.attempts >= OCR_MAX_ATTEMPTS) {
    await markExhaustedLeaseFailed(job, now);
    return null;
  }

  const leaseOwner = randomUUID();
  const leaseExpiresAt = new Date(Date.now() + OCR_LEASE_MS).toISOString();
  const claimed = await db
    .update(ocrJobs)
    .set({
      status: "running",
      attempts: sql`${ocrJobs.attempts} + 1`,
      leaseOwner,
      leaseExpiresAt,
      lastError: null,
      updatedAt: now,
    })
    .where(and(
      eq(ocrJobs.id, job.id),
      sql`${ocrJobs.attempts} < ${OCR_MAX_ATTEMPTS}`,
      or(
        eq(ocrJobs.status, "pending"),
        and(eq(ocrJobs.status, "running"), expiredLeaseCondition(now)),
      ),
    ))
    .returning();
  return claimed.length === 1 ? { ...claimed[0], leaseOwner } : null;
}

function startLeaseHeartbeat(job: ClaimedOcrJob): () => void {
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try {
      const now = new Date().toISOString();
      await db
        .update(ocrJobs)
        .set({
          leaseExpiresAt: new Date(Date.now() + OCR_LEASE_MS).toISOString(),
          updatedAt: now,
        })
        .where(and(
          eq(ocrJobs.id, job.id),
          eq(ocrJobs.status, "running"),
          eq(ocrJobs.leaseOwner, job.leaseOwner),
        ));
    } catch (error) {
      console.error(`[ocr] lease renewal failed for job ${job.id}:`, error);
    } finally {
      renewing = false;
    }
  }, Math.floor(OCR_LEASE_MS / 3));
  timer.unref();
  return () => clearInterval(timer);
}

function ownedRunningJob(job: ClaimedOcrJob) {
  return and(
    eq(ocrJobs.id, job.id),
    eq(ocrJobs.status, "running"),
    eq(ocrJobs.leaseOwner, job.leaseOwner),
  );
}

async function markJobStale(job: ClaimedOcrJob): Promise<void> {
  await db
    .update(ocrJobs)
    .set({
      status: "done",
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: STALE_JOB_MESSAGE,
      updatedAt: new Date().toISOString(),
    })
    .where(ownedRunningJob(job));
}

/** Document text and terminal job state commit together, guarded by both key and lease. */
async function finalizeSuccess(job: ClaimedOcrJob, extractedText: string): Promise<FinalState> {
  const cleanText = extractedText.trim();
  const now = new Date().toISOString();
  return db.transaction(async (tx): Promise<FinalState> => {
    const [current] = await tx
      .select({
        storageKey: documents.storageKey,
        description: documents.description,
        contentText: documents.contentText,
        deletedAt: documents.deletedAt,
      })
      .from(documents)
      .where(eq(documents.id, job.documentId))
      .limit(1);
    if (!current || current.storageKey !== job.storageKey || current.deletedAt) {
      const stale = await tx
        .update(ocrJobs)
        .set({
          status: "done",
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: STALE_JOB_MESSAGE,
          updatedAt: now,
        })
        .where(ownedRunningJob(job))
        .returning({ id: ocrJobs.id });
      return stale.length === 1 ? "stale" : "lost";
    }

    const updatedDocument = await tx
      .update(documents)
      .set({
        ocrText: cleanText || null,
        contentText: mergeContentAndOcrText(current.description, current.contentText, cleanText),
        ocrProcessed: cleanText ? 1 : 2,
        updatedAt: now,
      })
      .where(and(eq(documents.id, job.documentId), eq(documents.storageKey, job.storageKey)))
      .returning({ id: documents.id });
    if (updatedDocument.length !== 1) throw new Error("تغيّرت نسخة المستند أثناء إنهاء مهمة OCR");

    const finalized = await tx
      .update(ocrJobs)
      .set({
        status: "done",
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        updatedAt: now,
      })
      .where(ownedRunningJob(job))
      .returning({ id: ocrJobs.id });
    if (finalized.length !== 1) throw new Error("انتهت ملكية مهمة OCR قبل حفظ نتيجتها");
    return "done";
  });
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000) || "فشل OCR";
}

function isPermanentError(error: unknown): boolean {
  return error instanceof UnsupportedDocumentFormatError ||
    (typeof error === "object" && error !== null && (error as { permanent?: unknown }).permanent === true);
}

async function finalizeFailure(job: ClaimedOcrJob, error: unknown): Promise<FinalState> {
  const now = new Date().toISOString();
  const failed = isPermanentError(error) || job.attempts >= OCR_MAX_ATTEMPTS;
  const message = errorMessage(error);
  return db.transaction(async (tx): Promise<FinalState> => {
    const [current] = await tx
      .select({ storageKey: documents.storageKey, deletedAt: documents.deletedAt })
      .from(documents)
      .where(eq(documents.id, job.documentId))
      .limit(1);
    if (!current || current.storageKey !== job.storageKey || current.deletedAt) {
      const stale = await tx
        .update(ocrJobs)
        .set({
          status: "done",
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: STALE_JOB_MESSAGE,
          updatedAt: now,
        })
        .where(ownedRunningJob(job))
        .returning({ id: ocrJobs.id });
      return stale.length === 1 ? "stale" : "lost";
    }

    const updatedDocument = await tx
      .update(documents)
      .set({ ocrProcessed: failed ? -1 : 0, updatedAt: now })
      .where(and(eq(documents.id, job.documentId), eq(documents.storageKey, job.storageKey)))
      .returning({ id: documents.id });
    if (updatedDocument.length !== 1) throw new Error("تغيّرت نسخة المستند أثناء تسجيل فشل OCR");
    const finalized = await tx
      .update(ocrJobs)
      .set({
        status: failed ? "failed" : "pending",
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: message,
        updatedAt: now,
      })
      .where(ownedRunningJob(job))
      .returning({ id: ocrJobs.id });
    if (finalized.length !== 1) throw new Error("انتهت ملكية مهمة OCR قبل تسجيل فشلها");
    return failed ? "failed" : "pending";
  });
}

async function auditOcr(actor: OcrActor, documentId: number, failed: boolean, textFound: boolean) {
  try {
    await logAudit({
      userId: actor.id,
      userName: actor.name,
      action: failed ? "document.ocr_failed" : "document.ocr",
      entityType: "document",
      entityId: documentId,
      details: failed
        ? "تعذّر استخراج النص تلقائياً بعد الرفع"
        : textFound
          ? "استخراج النص تلقائياً بعد الرفع"
          : "تمت معالجة المستند ضوئياً (صورة بلا نص مستخرج)",
    });
  } catch (error) {
    console.error(`[ocr] audit failed for document ${documentId}:`, error);
  }
}

/**
 * Enqueue and process one durable attempt. OCR execution is bounded in-process;
 * SQLite ownership guards provide cross-process exactly-once finalization.
 */
export async function runUploadOcr(docId: number, storageKey: string, actor: OcrActor): Promise<void> {
  await enqueueOcrJob(docId, storageKey);
  await acquireOcrSlot();
  let job: ClaimedOcrJob | null = null;
  let stopHeartbeat: (() => void) | null = null;
  try {
    job = await claimOcrJob(docId, storageKey);
    if (!job) return;
    stopHeartbeat = startLeaseHeartbeat(job);

    const [current] = await db
      .select({ storageKey: documents.storageKey, deletedAt: documents.deletedAt })
      .from(documents)
      .where(eq(documents.id, docId))
      .limit(1);
    if (!current || current.storageKey !== storageKey || current.deletedAt) {
      await markJobStale(job);
      return;
    }

    let text: string;
    try {
      text = await extractDocumentText(resolveKey(storageKey));
    } catch (error) {
      const state = await finalizeFailure(job, error);
      if (state === "failed") await auditOcr(actor, docId, true, false);
      throw error;
    }

    const state = await finalizeSuccess(job, text);
    if (state === "done") await auditOcr(actor, docId, false, Boolean(text.trim()));
  } finally {
    stopHeartbeat?.();
    releaseOcrSlot();
  }
}

/** Resume table work only; audit action names play no part in recovery. */
export async function resumePendingOcr(): Promise<number> {
  const now = new Date().toISOString();
  const pending = await db.all<{
    document_id: number;
    storage_key: string;
    uploaded_by_id: number;
    uploader_name: string | null;
  }>(sql`
    SELECT j.document_id, j.storage_key, d.uploaded_by_id, u.name AS uploader_name
    FROM ocr_jobs AS j
    JOIN documents AS d ON d.id = j.document_id
    LEFT JOIN users AS u ON u.id = d.uploaded_by_id
    WHERE j.status = 'pending'
       OR (j.status = 'running' AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ${now}))
    ORDER BY j.id
  `);

  for (let offset = 0; offset < pending.length; offset += 25) {
    await Promise.all(pending.slice(offset, offset + 25).map(async (row) => {
      try {
        await runUploadOcr(
          row.document_id,
          row.storage_key,
          { id: row.uploaded_by_id, name: row.uploader_name },
        );
      } catch (error) {
        console.error(`[ocr] resume failed for document ${row.document_id}:`, error);
      }
    }));
  }
  return pending.length;
}
