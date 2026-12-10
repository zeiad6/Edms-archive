import { client, db, dbReady } from "@/db";
import { departments, documents, type Document, type User } from "@/db/schema";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { normalizeArabic, normalizeArabicTerm } from "@/lib/arabic";
import { sanitizeLikeQuery } from "@/lib/format";
import { canAccessDocument } from "@/lib/server";

export interface SpotlightSearchResult {
  id: number;
  title: string;
  docNumber: string;
  docType: string;
  status: string;
  departmentName: string;
  departmentColor: string;
  snippet?: string;
}

/** Quote every token and cap work so arbitrary user input cannot become FTS syntax. */
export function buildFts5MatchQuery(raw: string): string | null {
  const tokens = raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim().slice(0, 80))
    .filter((token) => /[\p{L}\p{N}]/u.test(token))
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"*`).join(" AND ");
}

let backfill: Promise<void> | null = null;

async function backfillMissingFtsRows(): Promise<void> {
  await dbReady;
  // Schema v5 owns this persistent external-content table and its triggers.
  // Only rows absent from the index are inserted; there is no temp table,
  // DELETE, rebuild, or per-query copy of the documents table.
  await client.execute(`
    INSERT INTO documents_fts(rowid, title, description, content_text, ocr_text)
    SELECT d.id, d.title, d.description, d.content_text, d.ocr_text
    FROM documents AS d
    WHERE NOT EXISTS (
      SELECT 1 FROM documents_fts_docsize AS indexed WHERE indexed.id = d.id
    )
  `);
}

/** One successful missing-row backfill per process; failures may be retried. */
export async function syncDocumentsFts5(): Promise<boolean> {
  if (!backfill) {
    backfill = backfillMissingFtsRows().catch((error) => {
      backfill = null;
      throw error;
    });
  }
  try {
    await backfill;
    return true;
  } catch (error) {
    console.warn("[fts5] persistent index unavailable; using filtered LIKE search:", error);
    return false;
  }
}

/** Search the persistent FTS5 table, with RBAC applied before IDs are returned. */
export async function searchSpotlightDocuments(
  user: User | null,
  rawQuery: string,
  limit: number = 12,
): Promise<SpotlightSearchResult[]> {
  if (!user) return [];
  const safeLimit = Math.max(1, Math.min(50, limit));
  const q = rawQuery.trim();

  const rbacConds = [isNull(documents.deletedAt)];
  if (user.role !== "admin") {
    rbacConds.push(
      or(
        eq(documents.departmentId, user.departmentId ?? -1),
        eq(documents.uploadedById, user.id),
      )!,
    );
    if (user.role === "staff") rbacConds.push(eq(documents.confidential, 0));
  }

  if (!q) {
    const recentRows = await db
      .select({ d: documents, deptName: departments.name, deptColor: departments.color })
      .from(documents)
      .leftJoin(departments, eq(documents.departmentId, departments.id))
      .where(and(...rbacConds))
      .orderBy(desc(documents.createdAt))
      .limit(safeLimit);
    return recentRows
      .filter((row) => canAccessDocument(user, row.d))
      .map((row) => ({
        id: row.d.id,
        title: row.d.title,
        docNumber: row.d.docNumber ?? "",
        docType: row.d.docType ?? "",
        status: row.d.status,
        departmentName: row.deptName ?? "",
        departmentColor: row.deptColor ?? "#94a3b8",
      }));
  }

  const matchedIds: number[] = [];
  const ftsQuery = buildFts5MatchQuery(q);
  if (ftsQuery && await syncDocumentsFts5()) {
    const accessSql = user.role === "admin"
      ? sql`d.deleted_at IS NULL`
      : user.role === "staff"
        ? sql`d.deleted_at IS NULL AND d.confidential = 0
              AND (d.department_id = ${user.departmentId ?? -1} OR d.uploaded_by_id = ${user.id})`
        : sql`d.deleted_at IS NULL
              AND (d.department_id = ${user.departmentId ?? -1} OR d.uploaded_by_id = ${user.id})`;
    try {
      const rows = await db.all<{ id: number }>(sql`
        SELECT documents_fts.rowid AS id
        FROM documents_fts
        JOIN documents AS d ON d.id = documents_fts.rowid
        WHERE documents_fts MATCH ${ftsQuery} AND ${accessSql}
        ORDER BY bm25(documents_fts, 10.0, 5.0, 2.0, 8.0)
        LIMIT ${safeLimit * 3}
      `);
      for (const row of rows) {
        const id = Number(row.id);
        if (Number.isInteger(id) && id > 0) matchedIds.push(id);
      }
    } catch {
      // The parameterized, RBAC-filtered LIKE path below remains safe.
    }
  }

  const normTerm = normalizeArabicTerm(q) || q;
  const rawLike = sanitizeLikeQuery(q);
  const normLike = sanitizeLikeQuery(normTerm);
  const likeCond = or(
    sql`${documents.title} LIKE ${rawLike} ESCAPE '\\'`,
    sql`${documents.description} LIKE ${rawLike} ESCAPE '\\'`,
    sql`${documents.contentText} LIKE ${rawLike} ESCAPE '\\'`,
    sql`${documents.ocrText} LIKE ${rawLike} ESCAPE '\\'`,
    sql`${documents.docNumber} LIKE ${rawLike} ESCAPE '\\'`,
    sql`${documents.title} LIKE ${normLike} ESCAPE '\\'`,
    sql`${documents.description} LIKE ${normLike} ESCAPE '\\'`,
    sql`${documents.contentText} LIKE ${normLike} ESCAPE '\\'`,
    sql`${documents.ocrText} LIKE ${normLike} ESCAPE '\\'`,
    ...(matchedIds.length > 0 ? [inArray(documents.id, matchedIds)] : []),
  )!;

  const candidateRows = await db
    .select({ d: documents, deptName: departments.name, deptColor: departments.color })
    .from(documents)
    .leftJoin(departments, eq(documents.departmentId, departments.id))
    .where(and(...rbacConds, likeCond))
    .orderBy(desc(documents.createdAt))
    .limit(safeLimit * 3);

  const pool = [...candidateRows];
  if (pool.length < safeLimit) {
    const fallbackRows = await db
      .select({ d: documents, deptName: departments.name, deptColor: departments.color })
      .from(documents)
      .leftJoin(departments, eq(documents.departmentId, departments.id))
      .where(and(...rbacConds))
      .orderBy(desc(documents.createdAt))
      .limit(150);
    const seen = new Set(pool.map((row) => row.d.id));
    const normQ = normalizeArabic(q);
    for (const row of fallbackRows) {
      if (seen.has(row.d.id)) continue;
      const haystack = normalizeArabic(
        `${row.d.title} ${row.d.description ?? ""} ${row.d.docNumber ?? ""} ${row.d.contentText ?? ""} ${row.d.ocrText ?? ""} ${row.deptName ?? ""}`,
      );
      if (haystack.includes(normQ)) {
        pool.push(row);
        seen.add(row.d.id);
      }
    }
  }

  const ftsRank = new Map(matchedIds.map((id, index) => [id, index]));
  pool.sort((a, b) => {
    const rankA = ftsRank.get(a.d.id) ?? 9999;
    const rankB = ftsRank.get(b.d.id) ?? 9999;
    if (rankA !== rankB) return rankA - rankB;
    return String(b.d.createdAt).localeCompare(String(a.d.createdAt));
  });

  const results: SpotlightSearchResult[] = [];
  for (const row of pool) {
    if (!canAccessDocument(user, row.d as Document)) continue;
    const bodyText = (row.d.ocrText || row.d.contentText || row.d.description || "").trim();
    results.push({
      id: row.d.id,
      title: row.d.title,
      docNumber: row.d.docNumber ?? "",
      docType: row.d.docType ?? "",
      status: row.d.status,
      departmentName: row.deptName ?? "",
      departmentColor: row.deptColor ?? "#94a3b8",
      snippet: bodyText ? bodyText.slice(0, 120) : undefined,
    });
    if (results.length >= safeLimit) break;
  }
  return results;
}
