// Remove exactly one historical TruffleHog finding that is a deliberate test
// fixture, not a production secret. This is not a global detector or path
// exclusion: every other result is preserved unchanged.
//
// Usage: node scripts/filter-secret-fixture.mjs <input.sarif> <output.sarif>
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/filter-secret-fixture.mjs <input.sarif> <output.sarif>");
  process.exit(2);
}

const sarif = JSON.parse(readFileSync(input, "utf8"));
const originalCount = sarif.runs?.reduce((total, run) => total + (run.results?.length ?? 0), 0) ?? 0;

sarif.runs = sarif.runs?.map((run) => ({
  ...run,
  results: (run.results ?? []).filter((result) => {
    const uri = result.locations?.[0]?.physicalLocation?.artifactLocation?.uri;
    const isFixture = result.ruleId === "URI" && uri === "electron/main.test.cjs";
    if (isFixture) {
      console.error("filter-secret-fixture: removed historical test fixture finding", {
        ruleId: result.ruleId,
        uri,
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
