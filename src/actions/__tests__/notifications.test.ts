// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const deleteWhere = vi.fn();
  const updateWhere = vi.fn();
  return {
    deleteWhere,
    updateWhere,
    delete: vi.fn(() => ({ where: deleteWhere })),
  };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/server", () => ({ getCurrentUser: vi.fn(async () => ({ id: 42 })) }));
vi.mock("@/db", () => ({
  db: {
    delete: mocks.delete,
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: mocks.updateWhere })),
    })),
  },
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    and: vi.fn((...conditions: unknown[]) => ({ kind: "and", conditions })),
    eq: vi.fn((column: unknown, value: unknown) => ({ kind: "eq", column, value })),
    isNull: vi.fn((column: unknown) => ({ kind: "isNull", column })),
    isNotNull: vi.fn((column: unknown) => ({ kind: "isNotNull", column })),
  };
});

import { deleteReadNotifications } from "@/actions/notifications";
import { notifications } from "@/db/schema";

beforeEach(() => {
  vi.clearAllMocks();
});

function scopedForm(type?: string) {
  const form = new FormData();
  if (type !== undefined) form.set("type", type);
  return form;
}

describe("deleteReadNotifications scope", () => {
  it("deletes only the current user's read rows when no type filter is active", async () => {
    await deleteReadNotifications(scopedForm());

    const predicate = mocks.deleteWhere.mock.calls[0][0] as {
      kind: string;
      conditions: { kind: string; column?: unknown; value?: unknown }[];
    };
    expect(predicate.kind).toBe("and");
    expect(predicate.conditions).toHaveLength(2);
    expect(predicate.conditions[0]).toMatchObject({
      kind: "eq",
      column: notifications.userId,
      value: 42,
    });
    expect(predicate.conditions[1]).toMatchObject({
      kind: "isNotNull",
      column: notifications.readAt,
    });
  });

  it("preserves the active type filter across every page, not only visible IDs", async () => {
    await deleteReadNotifications(scopedForm("approval_approved"));

    const predicate = mocks.deleteWhere.mock.calls[0][0] as {
      kind: string;
      conditions: { kind: string; column?: unknown; value?: unknown }[];
    };
    expect(predicate.conditions).toHaveLength(3);
    expect(predicate.conditions[1]).toMatchObject({
      kind: "eq",
      column: notifications.type,
      value: "approval_approved",
    });
    expect(predicate.conditions[2].kind).toBe("isNotNull");
  });

  it("rejects an invalid scope rather than broadening deletion to every type", async () => {
    await expect(deleteReadNotifications(scopedForm("not-a-notification-type"))).rejects.toThrow(
      "نطاق الإشعارات غير صالح",
    );
    expect(mocks.delete).not.toHaveBeenCalled();
  });
});
