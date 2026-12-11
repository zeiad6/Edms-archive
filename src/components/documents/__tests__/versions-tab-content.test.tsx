import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VersionsTabContent } from "@/components/documents/versions-tab-content";

const mocks = vi.hoisted(() => ({
  restore: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/actions/versions", () => ({ restoreVersion: mocks.restore }));
vi.mock("@/components/upload-version", () => ({ UploadVersion: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

const versions = [
  {
    v: {
      id: 2,
      version: 2,
      fileSize: 20,
      createdAt: "2026-01-02T00:00:00.000Z",
      note: null,
    },
    uploaderName: null,
  },
  {
    v: {
      id: 1,
      version: 1,
      fileSize: 10,
      createdAt: "2026-01-01T00:00:00.000Z",
      note: null,
    },
    uploaderName: null,
  },
];

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.restore.mockReset();
  mocks.refresh.mockClear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("VersionsTabContent restore pending behavior", () => {
  it("confirms restoration and ignores a second submit while pending", async () => {
    let finish!: () => void;
    mocks.restore.mockImplementation(() => new Promise<void>((resolve) => {
      finish = resolve;
    }));
    render(
      <VersionsTabContent
        versions={versions}
        docId={4}
        canWrite
        currentVersion={2}
      />,
    );

    const button = screen.getByRole("button", { name: "استرجاع" });
    const form = button.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocks.restore).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    const submitted = mocks.restore.mock.calls[0][0] as FormData;
    expect(submitted.get("documentId")).toBe("4");
    expect(submitted.get("versionId")).toBe("1");

    finish();
    await waitFor(() => expect(button).toBeEnabled());
  });
});
