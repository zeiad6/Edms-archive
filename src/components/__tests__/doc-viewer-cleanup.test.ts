import { describe, expect, it, vi } from "vitest";
import { releasePdfViewerResources, resetCanvasBackingStore } from "@/components/doc-viewer";
import type * as pdfjsLib from "pdfjs-dist";

function renderTask() {
  return { cancel: vi.fn() } as unknown as Pick<pdfjsLib.RenderTask, "cancel">;
}

function loadingTask() {
  return {
    destroy: vi.fn().mockResolvedValue(undefined),
  } as unknown as Pick<pdfjsLib.PDFDocumentLoadingTask, "destroy">;
}

function pdfDoc() {
  return {
    destroy: vi.fn().mockResolvedValue(undefined),
  } as unknown as Pick<pdfjsLib.PDFDocumentProxy, "destroy">;
}

describe("resetCanvasBackingStore (viewer cleanup lifecycle)", () => {
  it("releases the backing store of the canvas that was mounted when the effect ran", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;

    resetCanvasBackingStore(canvas);

    expect(canvas.width).toBe(1);
    expect(canvas.height).toBe(1);
  });

  it("tolerates a detached or missing canvas", () => {
    expect(() => resetCanvasBackingStore(null)).not.toThrow();
  });
});

describe("releasePdfViewerResources (viewer cleanup lifecycle)", () => {
  it("cancels the render task and destroys the loading task without double-destroying the document", async () => {
    const resources = {
      renderTask: renderTask(),
      loadingTask: loadingTask(),
      pdfDoc: pdfDoc(),
    };

    await releasePdfViewerResources(resources);

    expect(resources.renderTask.cancel).toHaveBeenCalledTimes(1);
    expect(resources.loadingTask.destroy).toHaveBeenCalledTimes(1);
    // A loading task owns its document, so the document must not be destroyed too.
    expect(resources.pdfDoc.destroy).not.toHaveBeenCalled();
  });

  it("destroys the document directly when there is no loading task", async () => {
    const resources = {
      renderTask: renderTask(),
      loadingTask: null,
      pdfDoc: pdfDoc(),
    };

    await releasePdfViewerResources(resources);

    expect(resources.pdfDoc.destroy).toHaveBeenCalledTimes(1);
    expect(resources.renderTask.cancel).toHaveBeenCalledTimes(1);
  });

  it("swallows teardown errors and accepts null resources", async () => {
    const boom = () => {
      throw new Error("already gone");
    };
    const resources = {
      renderTask: { cancel: boom } as unknown as Pick<pdfjsLib.RenderTask, "cancel">,
      loadingTask: { destroy: boom } as unknown as Pick<
        pdfjsLib.PDFDocumentLoadingTask,
        "destroy"
      >,
      pdfDoc: null,
    };

    await expect(releasePdfViewerResources(resources)).resolves.toBeUndefined();
  });
});
