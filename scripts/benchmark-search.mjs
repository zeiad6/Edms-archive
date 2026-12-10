import { createClient } from "@libsql/client";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const count = Number(valueOf("--documents", "10000"));
const iterations = Number(valueOf("--iterations", "7"));
const output = valueOf("--output", "search-benchmark.json");
if (!Number.isInteger(count) || count < 100 || !Number.isInteger(iterations) || iterations < 5) {
  throw new Error("Use --documents >=100 and --iterations >=5 for reproducible samples");
}

const dir = mkdtempSync(join(tmpdir(), "edms-search-benchmark-"));
const client = createClient({ url: `file:${join(dir, "benchmark.db")}` });
const terms = ["contract", "توريد", "token-42", "missing-term", "financial", "الحوكمة"];
const now = () => Number(process.hrtime.bigint()) / 1e6;
let peakRssBytes = 0;
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length - 1);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  return { min: sorted[0], p50: pick(0.5), p95: pick(0.95), max: sorted.at(-1), mean, stddev: Math.sqrt(variance) };
};

await client.execute("PRAGMA journal_mode=WAL");
await client.execute(`CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  content_text TEXT,
  department_id INTEGER NOT NULL,
  confidential INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
)`);
await client.execute("CREATE VIRTUAL TABLE documents_fts USING fts5(title, description, content_text, content='documents', content_rowid='id')");
await client.execute("BEGIN IMMEDIATE");
for (let id = 1; id <= count; id += 1) {
  const token = id % 100 === 0 ? `token-${id / 100}` : "ordinary";
  const title = id % 2 === 0 ? `financial contract ${token}` : `عقد توريد ${token}`;
  const body = `${title} الحوكمة الرقمية procurement archive document ${"ocr text ".repeat(30)}`;
  await client.execute({
    sql: "INSERT INTO documents(id,title,description,content_text,department_id,confidential,deleted_at) VALUES(?,?,?,?,?,?,?)",
    args: [id, title, body, body, id % 4 === 0 ? 2 : 1, id % 17 === 0 ? 1 : 0, id % 19 === 0 ? "deleted" : null],
  });
}
await client.execute("COMMIT");
await client.execute("INSERT INTO documents_fts(documents_fts) VALUES('rebuild')");

async function rebuildQuery(term) {
  await client.execute("CREATE VIRTUAL TABLE temp.query_fts USING fts5(title, description, content_text)");
  await client.execute("INSERT INTO temp.query_fts(rowid,title,description,content_text) SELECT id,title,description,content_text FROM documents");
  const result = await client.execute({
    sql: "SELECT d.id FROM documents d JOIN temp.query_fts f ON d.id=f.rowid WHERE temp.query_fts MATCH ? AND d.department_id=1 AND d.confidential=0 AND d.deleted_at IS NULL ORDER BY d.id",
    args: [term],
  });
  await client.execute("DROP TABLE temp.query_fts");
  return result.rows.map((row) => Number(row.id));
}
async function persistentQuery(term) {
  const result = await client.execute({
    sql: "SELECT d.id FROM documents d JOIN documents_fts f ON d.id=f.rowid WHERE documents_fts MATCH ? AND d.department_id=1 AND d.confidential=0 AND d.deleted_at IS NULL ORDER BY d.id",
    args: [term],
  });
  return result.rows.map((row) => Number(row.id));
}

for (const term of terms) {
  const baseline = await rebuildQuery(term);
  const candidate = await persistentQuery(term);
  if (JSON.stringify(baseline) !== JSON.stringify(candidate)) {
    throw new Error(`Correctness mismatch for ${term}: persistent FTS returned different authorized IDs`);
  }
}
await rebuildQuery(terms[0]);
await persistentQuery(terms[0]);

const samples = { rebuild: Object.fromEntries(terms.map((term) => [term, []])), persistent: Object.fromEntries(terms.map((term) => [term, []])) };
for (let iteration = 0; iteration < iterations; iteration += 1) {
  const variants = iteration % 2 === 0 ? ["rebuild", "persistent"] : ["persistent", "rebuild"];
  for (const variant of variants) {
    for (const term of terms) {
      const fn = variant === "rebuild" ? rebuildQuery : persistentQuery;
      const start = now();
      const ids = await fn(term);
      const elapsed = now() - start;
      peakRssBytes = Math.max(peakRssBytes, process.memoryUsage.rss());
      if (!Array.isArray(ids)) throw new Error("Benchmark query did not return a result array");
      samples[variant][term].push(elapsed);
    }
  }
}
const report = {
  methodology: "Same database and authorized IDs; alternating variant order; one warmup per variant; no outlier removal; algorithm benchmark, not an HTTP latency claim.",
  runtime: process.version,
  platform: `${process.platform}/${process.arch}`,
  commit: process.env.GITHUB_SHA ?? "unknown",
  documents: count,
  iterations,
  terms,
  peakRssBytes,
  samples,
  statistics: Object.fromEntries(Object.entries(samples).map(([variant, byTerm]) => [variant, Object.fromEntries(Object.entries(byTerm).map(([term, values]) => [term, stats(values)]))])),
};
writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report.statistics, null, 2));
client.close();
rmSync(dir, { recursive: true, force: true });
