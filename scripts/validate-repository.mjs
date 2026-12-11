import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
const errors = [];
const evidence = {};
const readJson = (path) => JSON.parse(readFileSync(resolve(root, path), "utf8"));
const readText = (path) => readFileSync(resolve(root, path), "utf8");
const check = (condition, message) => {
  if (!condition) errors.push(message);
};

const pkg = readJson("package.json");
const lock = readJson("package-lock.json");
const rootPackage = lock.packages?.[""] ?? {};
const notes = readText("RELEASE_NOTES.md");
const readme = readText("README.md");
const nvmrc = readText(".nvmrc").trim();

check(pkg.version === lock.version && pkg.version === rootPackage.version, "package.json and lockfile root versions differ");
check(notes.includes(pkg.version), `RELEASE_NOTES.md does not name ${pkg.version}`);
check(pkg.engines?.node === ">=24.15.0", "package.json must document Node >=24.15.0");
check(nvmrc === "24.15.0", ".nvmrc must pin the documented minimum Node 24.15.0");
check(pkg.license === "Apache-2.0", "package.json license must match LICENSE");
check(!pkg.dependencies?.dotenv, "unused dotenv runtime dependency returned");

for (const section of ["dependencies", "devDependencies"]) {
  for (const [name, specifier] of Object.entries(pkg[section] ?? {})) {
    check(rootPackage[section]?.[name] === specifier, `lockfile root ${section}.${name} differs from package.json`);
  }
}

const lockedNext = lock.packages?.["node_modules/next"]?.version;
check(lockedNext === pkg.dependencies.next, `Next manifest ${pkg.dependencies.next} and locked ${lockedNext} differ`);
check(lock.packages?.["node_modules/eslint-config-next"]?.version === pkg.devDependencies["eslint-config-next"], "eslint-config-next manifest and lock differ");
check(!readme.includes("releases/download/v1.0.7"), "README contains a stale v1.0.7 download link");
check(!readText("src/lib/password.ts").includes("12345678"), "shared bootstrap password returned to password.ts");
const seedSource = readText("src/lib/seed.ts");
check(!/(?:const\s+DEFAULT_PASSWORD|function\s+seedPassword)/.test(seedSource), "shared bootstrap password assignment returned to seed.ts");

const builder = readText("electron-builder.yml");
const electronVersion = /electronVersion:\s*(\d+\.\d+\.\d+)/.exec(builder)?.[1];
check(electronVersion === lock.packages?.["node_modules/electron"]?.version, "electron-builder and locked Electron versions differ");

const packagedWorker = "src/components/documents/pdf.worker.min.mjs";
const dependencyWorker = "node_modules/pdfjs-dist/build/pdf.worker.min.mjs";
if (existsSync(resolve(root, dependencyWorker))) {
  check(readFileSync(resolve(root, packagedWorker)).equals(readFileSync(resolve(root, dependencyWorker))), "vendored pdf.js worker differs from the locked package worker");
} else {
  errors.push("locked pdf.js worker is missing; run npm ci before repository validation");
}

const workflowFiles = ["ci.yml", "security.yml", "database-compatibility.yml", "performance.yml", "desktop-windows.yml", "release.yml", "lockfile.yml"];
for (const file of workflowFiles) {
  const path = `.github/workflows/${file}`;
  if (!existsSync(resolve(root, path))) continue;
  const text = readText(path);
  check(!text.includes("pull_request_target"), `${path} must not use pull_request_target`);
  check(!text.includes("npm audit fix --force"), `${path} must not force dependency updates`);
  check(!text.includes("trufflesecurity/trufflehog:latest"), `${path} uses mutable TruffleHog latest`);
  for (const match of text.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
    const action = match[1];
    if (action.startsWith("./") || action.startsWith("docker://")) continue;
    const ref = action.split("@").at(-1) ?? "";
    check(/^[0-9a-f]{40}$/.test(ref), `${path} action is not pinned to a full commit SHA: ${action}`);
  }
}

evidence.version = pkg.version;
evidence.node = nvmrc;
evidence.next = lockedNext;
evidence.electron = electronVersion;
evidence.pdfWorkerBytes = readFileSync(resolve(root, packagedWorker)).byteLength;
console.log(JSON.stringify({ ok: errors.length === 0, evidence, errors }, null, 2));
if (errors.length > 0) process.exitCode = 1;
