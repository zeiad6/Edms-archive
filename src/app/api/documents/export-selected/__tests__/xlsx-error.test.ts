// @vitest-environment node
// Regression test: an archive failure must reject `buildXlsxBuffer` instead of
// leaving the awaited promise pending forever and hanging the export route.
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const archiveError = new Error("archive failed");
  const errorHandlers: Array<(error: unknown) => void> = [];
  return { archiveError, errorHandlers };
});

vi.mock("archiver", () => ({
  ZipArchive: vi.fn(function ZipArchive() {
    return {
      on: (event: string, handler: (error: unknown) => void) => {
        if (event === "error") state.errorHandlers.push(handler);
      },
      pipe: () => {},
      append: () => {},
      finalize: () => {
        for (const handler of state.errorHandlers) handler(state.archiveError);
        return Promise.reject(state.archiveError);
      },
    };
  }),
}));

import { buildXlsxBuffer } from "../xlsx";

describe("buildXlsxBuffer archive failure", () => {
  it("rejects instead of leaving the awaited promise pending forever", async () => {
    await expect(buildXlsxBuffer([])).rejects.toThrow("archive failed");
  });
});
