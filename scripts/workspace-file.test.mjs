import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { workspaceFile } from "./workspace-file.mjs";

test("CI report paths stay inside the repository", () => {
  assert.equal(workspaceFile("scripts/result.json", "fallback.json"), path.resolve("scripts/result.json"));
  assert.equal(workspaceFile(undefined, "fallback.json"), path.resolve("fallback.json"));
  assert.throws(() => workspaceFile("../outside.json", "fallback.json"), /inside the repository/);
  assert.throws(() => workspaceFile("/tmp/outside.json", "fallback.json"), /inside the repository/);
  assert.throws(() => workspaceFile(".", "fallback.json"), /inside the repository/);
});

test("CI report paths reject links to files or directories outside the repository", (t) => {
  if (process.platform === "win32") {
    t.skip("Unix symlink creation does not require an elevated Windows privilege");
    return;
  }
  const base = mkdtempSync(path.join(tmpdir(), "edms-workspace-paths-"));
  const repository = path.join(base, "repository");
  const outside = path.join(base, "outside");
  mkdirSync(repository);
  mkdirSync(outside);
  const previousCwd = process.cwd();
  t.after(() => {
    process.chdir(previousCwd);
    rmSync(base, { recursive: true, force: true });
  });

  try {
    process.chdir(repository);
    const outsideFile = path.join(outside, "result.json");
    writeFileSync(outsideFile, "{}");
    symlinkSync(outside, path.join(repository, "reports"), "dir");
    symlinkSync(outsideFile, path.join(repository, "linked.json"), "file");
    symlinkSync(path.join(outside, "not-created.json"), path.join(repository, "dangling.json"), "file");

    assert.throws(() => workspaceFile("reports/result.json", "fallback.json"), /inside the repository/);
    assert.throws(() => workspaceFile("linked.json", "fallback.json"), /inside the repository/);
    assert.throws(() => workspaceFile("dangling.json", "fallback.json"), /dangling symlink/);

    writeFileSync(path.join(repository, "input.json"), "{}");
    assert.equal(workspaceFile("input.json", "fallback.json"), realpathSync(path.join(repository, "input.json")));
    writeFileSync(path.join(repository, "..report.json"), "{}");
    assert.equal(workspaceFile("..report.json", "fallback.json"), realpathSync(path.join(repository, "..report.json")));
  } finally {
    process.chdir(previousCwd);
  }
});
