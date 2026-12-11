// @vitest-environment node
import { afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "edms-thumbnails-"));

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("createImageThumbnail", () => {
  it("creates nested thumbnail parent directories and writes a real JPEG", async () => {
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", `file:${path.join(root, "data", "edms.db").replace(/\\/g, "/")}`);
    vi.stubEnv("EDMS_DATA_DIR", path.join(root, "data"));
    vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
    const { resolveKey, writeKey } = await import("@/lib/server");
    const { createImageThumbnail } = await import("@/lib/thumbnails");
    const sharp = (await import("sharp")).default;
    const key = "documents/2026/12/nested/image.png";
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    await writeKey(key, png);

    const thumbKey = await createImageThumbnail(key);
    expect(thumbKey).toBe("thumbnails/2026/12/nested/image.jpg");
    expect(thumbKey && existsSync(resolveKey(thumbKey))).toBe(true);
    const metadata = await sharp(resolveKey(thumbKey!)).metadata();
    expect(metadata.format).toBe("jpeg");
    expect(metadata.width).toBe(1);
    expect(metadata.height).toBe(1);
  });
});
