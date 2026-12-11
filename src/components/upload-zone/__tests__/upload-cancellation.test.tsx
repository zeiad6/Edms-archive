import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { UploadForm } from "@/components/upload-zone";

// The form uses next/navigation only for router.refresh() after a successful
// upload; tests of cancellation never reach a successful refresh, so stub it.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

class MockXHR {
  upload: { onprogress: null } = { onprogress: null };
  onabort: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onload: (() => void) | null = null;
  status = 200;
  responseText = '{"id": "1"}';
  aborted = false;
  abort = vi.fn(() => {
    this.aborted = true;
    this.onabort?.();
  });
  open = vi.fn();
  send = vi.fn();
  setRequestHeader = vi.fn();
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  overrideMimeType = vi.fn();
}

const created: MockXHR[] = [];
const OriginalXHR = globalThis.XMLHttpRequest;

beforeEach(() => {
  created.length = 0;
  globalThis.XMLHttpRequest = MockXHR as unknown as typeof XMLHttpRequest;
});

afterEach(() => {
  globalThis.XMLHttpRequest = OriginalXHR;
  vi.restoreAllMocks();
});

describe("upload cancellation", () => {
  it("aborts every in-flight XHR when the upload list is cleared", async () => {
    const file = new File(["contract"], "contract.pdf", { type: "application/pdf" });

    render(<UploadForm departments={[]} folders={[]} tags={[]} docTypes={[]} />);

    const input = screen.getByLabelText(/اختيار ملفات للرفع/);
    fireEvent.change(input, { target: { files: [file] } });

    // Begin the upload; the archive/submit button is shown while idle.
    const submit = screen.getByRole("button", { name: /إيداع/ });
    fireEvent.click(submit);

    // An XHR is now in flight and the form is busy.
    await waitFor(() => expect(created.length).toBe(1));
    const xhr = created[0];
    expect(xhr.aborted).toBe(false);

    // Clearing the uploads invokes clearAll, which aborts every XHR.
    const cancel = screen.getByRole("button", { name: /إلغاء الرفع/ });
    fireEvent.click(cancel);

    expect(xhr.abort).toHaveBeenCalled();
    expect(xhr.aborted).toBe(true);
  });
});
