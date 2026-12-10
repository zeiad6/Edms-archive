import { describe, expect, it } from "vitest";
import { reconcileSelection, toggleSelectedId } from "../documents-page-client";

describe("document selection scope", () => {
  it("drops selected IDs that are no longer visible", () => {
    const selected = new Set([1, 2, 3]);
    const reconciled = reconcileSelection(selected, new Set([2, 4]));

    expect([...reconciled]).toEqual([2]);
    expect([...selected]).toEqual([1, 2, 3]);
  });

  it("keeps the original set immutable when toggling card selection", () => {
    const selected = new Set([1]);
    const added = toggleSelectedId(selected, 2);
    const removed = toggleSelectedId(added, 1);

    expect([...added]).toEqual([1, 2]);
    expect([...removed]).toEqual([2]);
    expect([...selected]).toEqual([1]);
  });

  it("reconciles refreshed server rows without retaining stale documents", () => {
    expect(reconcileSelection(new Set([10, 11]), new Set()).size).toBe(0);
  });
});
