import { readFileSync, writeFileSync } from "node:fs";
import { workspaceFile } from "./workspace-file.mjs";

const input = workspaceFile(process.argv[2], "sbom-npm.json");
const output = workspaceFile(process.argv[3], "sbom-license-report.json");
const sbom = JSON.parse(readFileSync(input, "utf8"));
const components = sbom.components ?? sbom.packages ?? [];
const strongCopyleft = /(?:^|\W)(?:A?GPL)(?:-|\s|$)/i;
const records = components.map((component) => {
  const licenses = (component.licenses ?? []).map((entry) => entry.license?.id ?? entry.license?.name ?? entry.expression ?? entry.name ?? "UNKNOWN");
  if (licenses.length === 0 && component.license) licenses.push(component.license);
  const expression = licenses.join(" OR ") || "UNKNOWN";
  const alternatives = expression.toUpperCase().split(" OR ").map((value) => value.trim());
  const acceptableAlternative = alternatives.some((value) => !strongCopyleft.test(value));
  return {
    name: component.name ?? component.package?.name ?? "unknown",
    version: component.version ?? component.package?.version ?? "unknown",
    expression,
    policy: strongCopyleft.test(expression) && !acceptableAlternative ? "REJECT" : acceptableAlternative && strongCopyleft.test(expression) ? "DUAL_LICENSE_REVIEW" : "ACCEPT",
  };
});
const rejected = records.filter((record) => record.policy === "REJECT");
const review = records.filter((record) => record.policy === "DUAL_LICENSE_REVIEW");
const report = {
  policy: "Reject components available only under GPL/AGPL; flag dual-license combinations for human review; UNKNOWN is reported, not silently accepted.",
  components: records.length,
  unknown: records.filter((record) => record.expression === "UNKNOWN").length,
  dualLicenseReview: review,
  rejected,
  records,
};
writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ components: report.components, unknown: report.unknown, dualLicenseReview: review, rejected }, null, 2));
if (rejected.length > 0) process.exitCode = 1;
