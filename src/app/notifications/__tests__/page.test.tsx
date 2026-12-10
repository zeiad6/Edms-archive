import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import NotificationsPage from "@/app/notifications/page";

const mocks = vi.hoisted(() => ({
  selectCalls: 0,
  counts: [0, 0, 0, 0],
  offsets: [] as number[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));
vi.mock("@/lib/server", () => ({ getCurrentUser: vi.fn(async () => ({ id: 9 })) }));
vi.mock("@/lib/server-lang", () => ({ getServerLang: vi.fn(async () => "ar") }));
vi.mock("@/components/notifications/notification-list", () => ({
  NotificationList: () => <div>notification list</div>,
}));
vi.mock("@/components/notifications/notification-action-form", () => ({
  NotificationActionForm: ({ label, confirmation }: { label: string; confirmation?: string }) => (
    <div><button>{label}</button>{confirmation && <span>{confirmation}</span>}</div>
  ),
}));
vi.mock("@/db", () => ({
  db: {
    select: vi.fn((selection?: Record<string, unknown>) => {
      const call = mocks.selectCalls++;
      const count = mocks.counts[call] ?? 0;
      const chain: Record<string, unknown> = {};
      chain.from = vi.fn(() => chain);
      if (selection && "count" in selection) {
        chain.where = vi.fn(() => Promise.resolve([{ count }]));
        return chain;
      }
      chain.where = vi.fn(() => chain);
      chain.orderBy = vi.fn(() => chain);
      chain.limit = vi.fn(() => chain);
      chain.offset = vi.fn((offset: number) => {
        mocks.offsets.push(offset);
        return Promise.resolve([]);
      });
      return chain;
    }),
  },
}));

beforeEach(() => {
  mocks.selectCalls = 0;
  mocks.counts = [0, 0, 0, 0];
  mocks.offsets = [];
});

async function renderPage(searchParams: { type?: string; read?: string; page?: string }) {
  render(<>{await NotificationsPage({ searchParams: Promise.resolve(searchParams) })}</>);
}

describe("NotificationsPage scopes and pagination", () => {
  it("uses a second server page after the first 100 rows and confirms the full filtered delete count", async () => {
    mocks.counts = [2, 150, 150, 0];
    await renderPage({ type: "approval_approved", read: "read", page: "2" });

    expect(mocks.offsets).toEqual([100]);
    expect(screen.getByText(/الصفحة 2 من 2/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "حذف المقروءة" })).toBeInTheDocument();
    expect(screen.getByText(/150 إشعاراً مقروءاً/)).toBeInTheDocument();
    expect(screen.getByText(/جميع الصفحات/)).toBeInTheDocument();
  });

  it("hides delete-read for an unread-only scope with no read rows", async () => {
    mocks.counts = [2, 2, 0, 2];
    await renderPage({ read: "unread" });

    expect(screen.queryByRole("button", { name: "حذف المقروءة" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "تحديد الكل كمقروء" })).toBeInTheDocument();
  });
});
