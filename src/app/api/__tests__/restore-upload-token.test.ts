// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdmZip from "adm-zip";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { POST } from "@/app/api/restore/route";

const authState = vi.hoisted(() => ({
  user: { id: 1, name: "Restore administrator" } as { id: number; name: string } | null,
}));
const runtimeState = vi.hoisted(() => ({ dataDir: "", storageDir: "", scriptsDir: "" }));
const routeMocks = vi.hoisted(() => ({
  createPreUpgradeSnapshot: vi.fn(),
  logAudit: vi.fn(),
}));

vi.mock("@/lib/server", () => ({
  getCurrentUser: async () => authState.user,
  logAudit: routeMocks.logAudit,
}));
vi.mock("@/lib/permissions", () => ({ can: () => true }));
vi.mock("@/lib/upgrade-engine", () => ({
  createPreUpgradeSnapshot: routeMocks.createPreUpgradeSnapshot,
  TARGET_SCHEMA_VERSION: 3,
}));
vi.mock("@/lib/sqlite-validation", () => ({ validateSqliteDatabaseFile: vi.fn() }));
vi.mock("@/lib/runtime-paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime-paths")>();
  return {
    ...actual,
    resolveRuntimePaths: () => ({
      databaseUrl: `file:${path.join(runtimeState.dataDir, "edms.db")}`,
      dataDir: runtimeState.dataDir,
      dbFile: path.join(runtimeState.dataDir, "edms.db"),
      storageDir: runtimeState.storageDir,
      scriptsDir: runtimeState.scriptsDir,
    }),
  };
});

const TEN_MINUTES_MS = 10 * 60 * 1000;
let root: string;

function backupZip(): Buffer {
  const zip = new AdmZip();
  zip.addFile("manifest.json", Buffer.from(JSON.stringify({
    app: "edms-archive",
    parts: [{ id: "storage", name: "Storage", size: 8, count: 1 }],
  })));
  zip.addFile("storage/documents/new.txt", Buffer.from("new file"));
  return zip.toBuffer();
}

function phase1Request(bytes = backupZip()): Request {
  const form = new FormData();
  form.append(
    "file",
    new File([Uint8Array.from(bytes).buffer], "backup.zip", { type: "application/zip" }),
  );
  return new Request("http://localhost/api/restore", { method: "POST", body: form });
}

function phase2Request(token: string, confirmRestart = true): Request {
  const form = new FormData();
  form.append("uploadToken", token);
  form.append("selectedParts", "storage");
  form.append("confirmRestart", String(confirmRestart));
  // Deliberately no file: the server must reload the phase-1 upload.
  return new Request("http://localhost/api/restore", { method: "POST", body: form });
}

function uploadDir(): string {
  return path.join(runtimeState.dataDir, "restore-uploads");
}

function uploadFiles(): string[] {
  return existsSync(uploadDir()) ? readdirSync(uploadDir()).sort() : [];
}

async function issueToken(): Promise<{ token: string; body: Record<string, unknown> }> {
  const response = await POST(phase1Request());
  expect(response.status).toBe(200);
  const body = await response.json() as Record<string, unknown>;
  expect(body.ok).toBe(true);
  expect(body.needSelection).toBe(true);
  expect(typeof body.uploadToken).toBe("string");
  return { token: body.uploadToken as string, body };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "edms-restore-upload-token-"));
  runtimeState.dataDir = path.join(root, "data");
  runtimeState.storageDir = path.join(root, "storage");
  runtimeState.scriptsDir = path.join(root, "scripts");
  mkdirSync(runtimeState.dataDir, { recursive: true });
  authState.user = { id: 1, name: "Restore administrator" };
  routeMocks.createPreUpgradeSnapshot.mockReset();
  routeMocks.createPreUpgradeSnapshot.mockResolvedValue(path.join(root, "safety-snapshot.db"));
  routeMocks.logAudit.mockReset();
  routeMocks.logAudit.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("single-use restore upload tokens", () => {
  it("stores an owner-only random upload and applies phase 2 without a second file", async () => {
    const { token, body } = await issueToken();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(body.manifest).toEqual({
      parts: [{ id: "storage", name: "Storage", size: 8, count: 1 }],
    });
    expect(uploadFiles()).toEqual([`${token}.json`, `${token}.zip`].sort());
    expect(statSync(uploadDir()).mode & 0o077).toBe(0);
    expect(statSync(path.join(uploadDir(), `${token}.zip`)).mode & 0o077).toBe(0);
    expect(statSync(path.join(uploadDir(), `${token}.json`)).mode & 0o077).toBe(0);
    expect(JSON.parse(readFileSync(path.join(uploadDir(), `${token}.json`), "utf8")).userId).toBe("1");

    const response = await POST(phase2Request(token));

    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.applied).toEqual([]);
    expect(result.pendingRestart).toEqual(["storage"]);
    expect(result.restartRequired).toBe(true);
    expect(uploadFiles()).toEqual([]);
    const pending = JSON.parse(readFileSync(path.join(runtimeState.dataDir, "restore-pending.json"), "utf8"));
    expect(pending.parts).toEqual(["storage"]);
    expect(readFileSync(path.join(pending.stagingDir, "storage/documents/new.txt"), "utf8")).toBe("new file");
  });

  it("rejects and cleans an expired token before creating a snapshot", async () => {
    const start = 1_760_000_000_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const { token } = await issueToken();
    now.mockReturnValue(start + TEN_MINUTES_MS + 1);

    const response = await POST(phase2Request(token));

    expect(response.status).toBe(410);
    expect(routeMocks.createPreUpgradeSnapshot).not.toHaveBeenCalled();
    expect(uploadFiles()).toEqual([]);
  });

  it("does not let another administrator claim or consume the upload", async () => {
    const { token } = await issueToken();
    authState.user = { id: 2, name: "Other administrator" };

    const denied = await POST(phase2Request(token));

    expect(denied.status).toBe(403);
    expect(routeMocks.createPreUpgradeSnapshot).not.toHaveBeenCalled();
    expect(uploadFiles()).toEqual([`${token}.json`, `${token}.zip`].sort());

    authState.user = { id: 1, name: "Restore administrator" };
    const applied = await POST(phase2Request(token));
    expect(applied.status).toBe(200);
    expect(uploadFiles()).toEqual([]);
  });

  it("rejects replay after successful consumption", async () => {
    const { token } = await issueToken();
    expect((await POST(phase2Request(token))).status).toBe(200);

    const replay = await POST(phase2Request(token));

    expect(replay.status).toBe(410);
    expect(routeMocks.createPreUpgradeSnapshot).toHaveBeenCalledTimes(1);
    expect(uploadFiles()).toEqual([]);
  });

  it("consumes the token on phase-2 failure as well as success", async () => {
    const { token } = await issueToken();

    const failed = await POST(phase2Request(token, false));

    expect(failed.status).toBe(400);
    expect(uploadFiles()).toEqual([]);
    expect(routeMocks.createPreUpgradeSnapshot).not.toHaveBeenCalled();
    expect((await POST(phase2Request(token))).status).toBe(410);
  });

  it("cleans stale uploads when a new archive is uploaded", async () => {
    const start = 1_760_000_000_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const { token: staleToken } = await issueToken();
    now.mockReturnValue(start + TEN_MINUTES_MS + 1);

    const { token: freshToken } = await issueToken();

    expect(freshToken).not.toBe(staleToken);
    expect(uploadFiles()).toEqual([`${freshToken}.json`, `${freshToken}.zip`].sort());
  });

  it("rejects path-like tokens without touching files outside the upload directory", async () => {
    const outside = path.join(root, "outside.zip");
    writeFileSync(outside, "keep");

    const response = await POST(phase2Request("../outside"));

    expect(response.status).toBe(400);
    expect(readFileSync(outside, "utf8")).toBe("keep");
    expect(routeMocks.createPreUpgradeSnapshot).not.toHaveBeenCalled();
  });
});
