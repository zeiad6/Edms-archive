import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { documents, departments, users, tags, documentTags, docTypes } from "@/db/schema";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { documentVisibilityPredicate, getCurrentUser } from "@/lib/server";
import { sanitizeLikeQuery } from "@/lib/format";
import { clampPagination } from "@/lib/services/pagination";
import { tokenizeArabicQuery, normalizeArabicTerm } from "@/lib/arabic";
import { buildFts5MatchQuery } from "@/lib/fts";
import { safeParseJson } from "@/lib/api-schemas";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const dateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
const advancedSearchSchema = z.object({
  query: z.string().trim().max(200).default(""),
  operator: z.enum(["AND", "OR"]).default("AND"),
  docTypes: z.array(z.string().trim().min(1).max(100)).max(25).default([]),
  departments: z.array(z.number().int().positive()).max(50).default([]),
  tagIds: z.array(z.number().int().positive()).max(50).default([]),
  statuses: z.array(z.enum(["draft", "pending_review", "active", "archived"])).max(4).default([]),
  dateFrom: dateInput,
  dateTo: dateInput,
  page: z.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(50),
}).strict();

function likeTextCondition(term: string): SQL {
  const pattern = sanitizeLikeQuery(term);
  return sql`(
    coalesce(${documents.title}, '') LIKE ${pattern} ESCAPE '\\' OR
    coalesce(${documents.description}, '') LIKE ${pattern} ESCAPE '\\' OR
    coalesce(${documents.contentText}, '') LIKE ${pattern} ESCAPE '\\' OR
    coalesce(${documents.docNumber}, '') LIKE ${pattern} ESCAPE '\\' OR
    coalesce(${documents.originalName}, '') LIKE ${pattern} ESCAPE '\\'
  )`;
}

/**
 * The persistent, trigger-maintained FTS table covers the large text columns.
 * Reference and original filenames stay as small LIKE supplements because they
 * are not FTS columns. Long token lists use the bounded LIKE fallback instead
 * of constructing an oversized MATCH expression.
 */
function textCondition(term: string, useFts: boolean): SQL {
  const match = useFts ? buildFts5MatchQuery(term) : null;
  if (!match) return likeTextCondition(term);

  const pattern = sanitizeLikeQuery(term);
  return sql`(
    ${documents.id} IN (
      SELECT rowid FROM documents_fts WHERE documents_fts MATCH ${match}
    ) OR
    coalesce(${documents.docNumber}, '') LIKE ${pattern} ESCAPE '\\' OR
    coalesce(${documents.originalName}, '') LIKE ${pattern} ESCAPE '\\'
  )`;
}

export async function POST(request: NextRequest) {
  try {
    return await handlePost(request);
  } catch (e) {
    console.error("[search/advanced] failed", e);
    return NextResponse.json({ error: "خطأ داخلي في البحث" }, { status: 500 });
  }
}

async function handlePost(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "غير مصرّح" }, { status: 401 });
  }

  const parsed = await safeParseJson(request, advancedSearchSchema);
  if (!parsed.success) {
    return NextResponse.json({ error: "مدخلات بحث غير صالحة" }, { status: 400 });
  }
  const {
    query,
    operator,
    docTypes: docTypeFilters,
    departments: deptIds,
    tagIds,
    statuses,
    dateFrom,
    dateTo,
    page,
    pageSize,
  } = parsed.data;
  const { page: safePage, pageSize: safePageSize, offset } = clampPagination({ page, pageSize });
  const conditions: SQL[] = [documentVisibilityPredicate(user)];

  const terms = query ? tokenizeArabicQuery(query) : [];
  const useFts = terms.length > 0 && terms.length <= 8;
  if (terms.length > 0) {
    const termConditions = terms.map((term) => textCondition(term, useFts));
    if (operator === "AND") conditions.push(...termConditions);
    else conditions.push(sql`(${sql.join(termConditions, sql.raw(" OR "))})`);
  }

  const notTerms = query
    ? query
      .split(/\s+/)
      .filter((term) => term.startsWith("-"))
      .map((term) => normalizeArabicTerm(term.slice(1)))
      .filter(Boolean)
    : [];
  for (const term of notTerms) {
    conditions.push(sql`NOT (${textCondition(term, useFts)})`);
  }

  if (docTypeFilters.length > 0) conditions.push(inArray(documents.docType, docTypeFilters));
  if (deptIds.length > 0) conditions.push(inArray(documents.departmentId, deptIds));
  if (statuses.length > 0) conditions.push(inArray(documents.status, statuses));
  if (dateFrom) conditions.push(sql`${documents.docDate} >= ${dateFrom}`);
  if (dateTo) conditions.push(sql`${documents.docDate} <= ${dateTo}`);
  if (tagIds.length > 0) {
    conditions.push(
      sql`${documents.id} IN (SELECT document_id FROM ${documentTags} WHERE ${inArray(documentTags.tagId, tagIds)})`
    );
  }

  const whereClause = and(...conditions);
  const [countResult, rows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)` })
      .from(documents)
      .where(whereClause),
    db
      .select({
        id: documents.id,
        title: documents.title,
        docNumber: documents.docNumber,
        docType: documents.docType,
        status: documents.status,
        fileSize: documents.fileSize,
        fileExt: documents.fileExt,
        mimeType: documents.mimeType,
        docDate: documents.docDate,
        createdAt: documents.createdAt,
        version: documents.version,
        confidential: documents.confidential,
        deptName: departments.name,
        deptColor: departments.color,
        docTypeColor: docTypes.color,
        uploaderName: users.name,
        uploaderColor: users.avatarColor,
        tags: sql<string | null>`(
          SELECT group_concat(${tags.name}, ', ')
          FROM ${documentTags}
          LEFT JOIN ${tags} ON ${documentTags.tagId} = ${tags.id}
          WHERE ${documentTags.documentId} = ${documents.id}
        )`,
      })
      .from(documents)
      .leftJoin(departments, eq(documents.departmentId, departments.id))
      .leftJoin(docTypes, eq(documents.docType, docTypes.name))
      .leftJoin(users, eq(documents.uploadedById, users.id))
      .where(whereClause)
      .orderBy(desc(documents.createdAt), desc(documents.id))
      .limit(safePageSize)
      .offset(offset),
  ]);

  const total = Number(countResult[0]?.total ?? 0);
  return NextResponse.json({
    results: rows.map((row) => ({
      id: row.id,
      title: row.title,
      docNumber: row.docNumber,
      docType: row.docType,
      docTypeColor: row.docTypeColor,
      status: row.status,
      fileSize: row.fileSize,
      fileExt: row.fileExt,
      mimeType: row.mimeType,
      docDate: row.docDate,
      createdAt: row.createdAt,
      version: row.version,
      confidential: row.confidential,
      deptName: row.deptName,
      deptColor: row.deptColor,
      uploaderName: row.uploaderName,
      uploaderColor: row.uploaderColor,
      tags: row.tags,
    })),
    total,
    page: safePage,
    pageSize: safePageSize,
    totalPages: Math.ceil(total / safePageSize),
  });
}
