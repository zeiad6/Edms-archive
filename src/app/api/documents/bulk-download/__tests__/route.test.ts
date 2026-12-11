// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  docs: [] as Array<{ id: number; originalName: string; fileName: string; storageKey: string; deletedAt: string | null }>,
  user: { id: 1, name: "archive tester" } as { id: number; name: string } | null,
}));

vi.mock("@/lib/server", () => ({
  getCurrentUser: async () => state.user,
  loadAccessibleDocs: async (_user: unknown, ids: number[], opts: { excludeDeleted?: boolean } = {}) => {
    const accessible = state.docs.filter((doc) => ids.includes(doc.id) && !(opts.excludeDeleted && doc.deletedAt));
    return { accessible, skipped: ids.length - accessible.length, found: state.docs.length };
  },
  resolveKey: (key: string) => key,
  logAudit: vi.fn(async () => {}),
}));

import { POST, uniqueZipName } from "../route";

function request(ids: number[]) {
  return new NextRequest("http://localhost/api/documents/bulk-download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`archive timed out after ${milliseconds}ms`)), milliseconds);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function digest(value: Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

describe("bulk ZIP streams", () => {
  beforeEach(() => {
    state.docs = [];
    state.user = { id: 1, name: "archive tester" };
  });

  it("returns and finalizes 50 archives with case-insensitively unique names and intact payloads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "edms-bulk-stream-"));
    try {
      const expectedHashes = new Set<string>();
      state.docs = Array.from({ length: 50 }, (_, index) => {
        const payload = randomBytes(16 * 1024);
        expectedHashes.add(digest(payload));
        const storageKey = join(dir, `${index}.bin`);
        writeFileSync(storageKey, payload);
        const originalName = index % 2 === 0 ? "Report.pdf" : "report.PDF";
        return { id: index + 1, originalName, fileName: originalName, storageKey, deletedAt: null };
      });

      const response = await within(POST(request(state.docs.map((doc) => doc.id))), 5_000);
      expect(response.status).toBe(200);
      const archive = new AdmZip(Buffer.from(await within(response.arrayBuffer(), 20_000)));
      const entries = archive.getEntries().filter((entry) => !entry.isDirectory);
      expect(entries).toHaveLength(50);
      expect(new Set(entries.map((entry) => entry.entryName.normalize("NFKC").toLowerCase())).size).toBe(50);
      expect(new Set(entries.map((entry) => digest(entry.getData())))).toEqual(expectedHashes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns the ZIP response without awaiting finalization of an unconsumed, larger-than-buffer archive", async () => {
    const dir = mkdtempSync(join(tmpdir(), "edms-bulk-noawait-"));
    try {
      // Incompressible and larger than the combined PassThrough + archiver
      // buffers, so awaiting finalize() before returning would deadlock here.
      const payload = randomBytes(8 * 1024 * 1024);
      const storageKey = join(dir, "big.bin");
      writeFileSync(storageKey, payload);
      state.docs = [{ id: 1, originalName: "big.bin", fileName: "big.bin", storageKey, deletedAt: null }];

      // The response body is deliberately not consumed before this resolves.
      const response = await within(POST(request([1])), 5_000);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/zip");

      const archive = new AdmZip(Buffer.from(await within(response.arrayBuffer(), 30_000)));
      const entries = archive.getEntries().filter((entry) => !entry.isDirectory);
      expect(entries).toHaveLength(1);
      expect(digest(entries[0].getData())).toBe(digest(payload));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops the archive when the consumer disconnects before reading the response", async () => {
    const dir = mkdtempSync(join(tmpdir(), "edms-bulk-abort-"));
    try {
      const storageKey = join(dir, "small.bin");
      writeFileSync(storageKey, Buffer.from("bulk-abort"));
      state.docs = [{ id: 2, originalName: "small.bin", fileName: "small.bin", storageKey, deletedAt: null }];

      const response = await within(POST(request([2])), 5_000);
      expect(response.status).toBe(200);
      const body = response.body;
      if (!body) throw new Error("ZIP response body missing");

      // Cancelling the unread body closes the underlying PassThrough, which is
      // the exact path that must abort the archive instead of leaving it queued.
      await within(body.cancel(), 5_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries disambiguation when the id-suffixed candidate is already used", () => {
    const used = new Set<string>();
    expect(uniqueZipName({ id: 2, originalName: "same.pdf", fileName: "same.pdf" }, used)).toBe("same.pdf");
    expect(uniqueZipName({ id: 2, originalName: "same.pdf", fileName: "same.pdf" }, used)).toBe("same-2.pdf");
    expect(uniqueZipName({ id: 2, originalName: "same.pdf", fileName: "same.pdf" }, used)).toBe("same-2-2.pdf");
  });
});
