// Server-only module: never import it from csv-import.ts or client components.
import { docTypes } from "@/db/schema";

/**
 * Load document types once and build the same case-insensitive Arabic/English
 * name-to-ID map used by server-side CSV import callers. Keeping this query out
 * of csv-import.ts prevents database schema code from entering client bundles.
 */
export async function loadDocTypeIdMap(
  db: { select: typeof import("@/db").db["select"] },
): Promise<Map<string, number>> {
  const rows = await db
    .select({ id: docTypes.id, name: docTypes.name, nameEn: docTypes.nameEn })
    .from(docTypes);
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.name.toLowerCase(), row.id);
    if (row.nameEn) map.set(row.nameEn.toLowerCase(), row.id);
  }
  return map;
}
