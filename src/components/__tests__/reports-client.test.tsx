import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReportsData } from "@/lib/reports";
import { ReportsClient } from "@/app/reports/reports-client";

vi.mock("@/components/reports/dept-section", () => ({ DeptSection: () => null }));
vi.mock("@/components/reports/status-section", () => ({ StatusSection: () => null }));
vi.mock("@/components/reports/trend-section", () => ({ TrendSection: () => null }));
vi.mock("@/components/reports/user-section", () => ({ UserSection: () => null }));
vi.mock("@/components/reports/filter-controls", () => ({ DateRangeFilter: () => null }));

const data: ReportsData = {
  totalDocs: 1,
  totalSize: 100,
  docsByDept: [],
  docsByUser: [],
  byType: [{ type: "عقد", count: 1, size: 100 }],
  byStatus: [],
  monthly: [],
};

describe("ReportsClient type filtering", () => {
  it("keeps the type search input mounted for no-match and allows clearing it", async () => {
    const user = userEvent.setup();
    render(<ReportsClient data={data} />);
    const input = screen.getByPlaceholderText("بحث في الأنواع...");

    await user.type(input, "لا يوجد");
    expect(screen.getByText("لا توجد نتائج مطابقة.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("بحث في الأنواع...")).toBeInTheDocument();
    expect(screen.queryByText("عقد")).not.toBeInTheDocument();

    await user.clear(input);
    expect(screen.getByText("عقد")).toBeInTheDocument();
  });
});
