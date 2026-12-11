// Remove exactly the historical TruffleHog findings that are deliberate test
// fixtures, not production secrets. This is not a global detector or path
// exclusion: every other result is preserved unchanged.
//
// Usage: node scripts/filter-secret-fixture.mjs <input.sarif> <output.sarif>
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/filter-secret-fixture.mjs <input.sarif> <output.sarif>");
  process.exit(2);
}

const historicalFixtures = [
  { ruleId: "URI", uri: "electron/main.test.cjs", startLine: 437 },
  { ruleId: "URI", uri: "docs/engineering/SECURITY_FIX_LOG.md", startLine: 11 },
];

function isHistoricalFixture(result) {
  const location = result.locations?.[0]?.physicalLocation;
  const uri = location?.artifactLocation?.uri;
  const startLine = location?.region?.startLine;
  return historicalFixtures.some(
    (fixture) => fixture.ruleId === result.ruleId && fixture.uri === uri && fixture.startLine === startLine,
  );
}

const sarif = JSON.parse(readFileSync(input, "utf8"));
const originalCount = sarif.runs?.reduce((total, run) => total + (run.results?.length ?? 0), 0) ?? 0;

sarif.runs = sarif.runs?.map((run) => ({
  ...run,
  results: (run.results ?? []).filter((result) => {
    const isFixture = isHistoricalFixture(result);
    if (isFixture) {
      console.error("filter-secret-fixture: removed historical test fixture finding", {
        ruleId: result.ruleId,
        uri: result.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
      });
    }
    return !isFixture;
  }),
})) ?? [];

const remaining = sarif.runs.reduce((total, run) => total + (run.results?.length ?? 0), 0);
for (const run of sarif.runs) {
  for (const result of run.results ?? []) {
    const uri = result.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? "<unknown>";
    console.error(`filter-secret-fixture: remaining finding ${result.ruleId ?? "<unknown>"} at ${uri}`);
  }
}
writeFileSync(output, `${JSON.stringify(sarif, null, 2)}\n`);
console.error(`filter-secret-fixture: ${originalCount} -> ${remaining} findings`);
