import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApprovalCard, type ApprovalRow } from "@/components/approvals/approval-card";

const actionMocks = vi.hoisted(() => ({
  approve: vi.fn(),
  reject: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/actions/approvals", () => ({
  approveDocument: actionMocks.approve,
  rejectDocument: actionMocks.reject,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: actionMocks.refresh }),
}));
vi.mock("@/components/ui", () => ({
  Card: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Avatar: () => null,
  StatusBadge: () => null,
}));

const request: ApprovalRow = {
  id: 7,
  documentId: 11,
  assignedToId: 3,
  status: "pending",
  comment: null,
  responseNote: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  respondedAt: null,
  docTitle: "عقد اختبار",
  docNumber: null,
  docStatus: "pending_review",
  requesterName: "طالب",
  requesterColor: "#000000",
  requesterTitle: null,
  assigneeName: null,
  assigneeColor: null,
};

beforeEach(() => {
  vi.restoreAllMocks();
  actionMocks.approve.mockReset();
  actionMocks.reject.mockReset();
  actionMocks.refresh.mockClear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("ApprovalCard decision pending behavior", () => {
  it("prevents a double submit and exposes a disabled pending state", async () => {
    let finish!: () => void;
    actionMocks.approve.mockImplementation(() => new Promise<void>((resolve) => {
      finish = resolve;
    }));
    render(<ApprovalCard req={request} isApprover canApprove />);

    const button = screen.getByRole("button", { name: "اعتماد" });
    const form = button.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(actionMocks.approve).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: "رفض" })).toBeDisabled();
    expect(window.confirm).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("shows a localized inline server error after rejection fails", async () => {
    actionMocks.reject.mockRejectedValue(new Error("يرجى كتابة سبب الرفض"));
    render(<ApprovalCard req={request} isApprover canApprove />);

    fireEvent.change(screen.getByPlaceholderText("سبب الرفض..."), {
      target: { value: "السبب" },
    });
    fireEvent.click(screen.getByRole("button", { name: "رفض" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("يرجى كتابة سبب الرفض");
    expect(actionMocks.reject).toHaveBeenCalledTimes(1);
  });
});
