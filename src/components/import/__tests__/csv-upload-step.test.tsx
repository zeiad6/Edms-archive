import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UploadStep } from "@/components/import/csv-upload-step";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("UploadStep accessibility and FileReader failures", () => {
  it("opens the file picker from the keyboard-focused drop zone", async () => {
    const user = userEvent.setup();
    const inputClick = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render(<UploadStep onParsed={vi.fn()} />);

    const dropZone = screen.getByRole("button", { name: /اسحب وأفلت ملف CSV/ });
    await user.tab();
    expect(dropZone).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(inputClick).toHaveBeenCalledTimes(1);
  });

  it("shows an explicit inline error when FileReader fails", async () => {
    class FailingReader {
      result = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      readAsText() {
        this.onerror?.();
      }
    }
    vi.stubGlobal("FileReader", FailingReader);
    const onParsed = vi.fn();
    const { container } = render(<UploadStep onParsed={onParsed} />);

    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, {
      target: { files: [new File(["title\nrow"], "records.csv", { type: "text/csv" })] },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("تعذّر قراءة الملف");
    expect(onParsed).not.toHaveBeenCalled();
  });
});
