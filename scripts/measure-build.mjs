import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { workspaceFile } from "./workspace-file.mjs";

const root = workspaceFile(process.argv[2], ".next/static");
const output = workspaceFile(process.argv[3], "bundle-sizes.json");
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile() && /\.(js|css)$/.test(entry.name)) {
      const bytes = readFileSync(path);
      files.push({ path: relative(root, path).replaceAll("\\", "/"), bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length });
    }
  }
}
walk(root);
files.sort((a, b) => b.bytes - a.bytes);
const report = {
  commit: process.env.GITHUB_SHA || "unknown",
  fileCount: files.length,
  bytes: files.reduce((sum, file) => sum + file.bytes, 0),
  gzipBytes: files.reduce((sum, file) => sum + file.gzipBytes, 0),
  largest: files.slice(0, 30),
  files,
};
writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ fileCount: report.fileCount, bytes: report.bytes, gzipBytes: report.gzipBytes, largest: report.largest.slice(0, 10) }, null, 2));
