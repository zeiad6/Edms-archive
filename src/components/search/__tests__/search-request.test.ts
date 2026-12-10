import { describe, expect, it } from "vitest";
import { SearchRequestCoordinator } from "../search-request";

describe("SearchRequestCoordinator", () => {
  it("aborts and supersedes the previous request", () => {
    const coordinator = new SearchRequestCoordinator();
    const slow = coordinator.begin();
    const fast = coordinator.begin();

    expect(slow.signal.aborted).toBe(true);
    expect(fast.signal.aborted).toBe(false);
    expect(coordinator.isCurrent(slow.id)).toBe(false);
    expect(coordinator.isCurrent(fast.id)).toBe(true);
  });

  it("does not let an older completion finish the current request", () => {
    const coordinator = new SearchRequestCoordinator();
    const slow = coordinator.begin();
    const fast = coordinator.begin();

    coordinator.finish(slow.id);
    expect(coordinator.isCurrent(fast.id)).toBe(true);
    coordinator.finish(fast.id);
    expect(coordinator.isCurrent(fast.id)).toBe(true);
  });

  it("invalidates and aborts outstanding work when filters reset", () => {
    const coordinator = new SearchRequestCoordinator();
    const request = coordinator.begin();
    coordinator.invalidate();

    expect(request.signal.aborted).toBe(true);
    expect(coordinator.isCurrent(request.id)).toBe(false);
  });
});
