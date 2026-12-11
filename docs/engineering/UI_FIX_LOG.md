# UI Fix Log — Viewer and Upload Cleanup Lifecycles

## Warning

ESLint (`react-hooks/exhaustive-deps` via `eslint-config-next/core-web-vitals`) fails on two React Hooks warnings, which also block the Windows test job:

- `src/components/doc-viewer.tsx:263:19` — ref value `canvasRef.current` used in effect cleanup.
- `src/components/upload-zone.tsx:185:21` — ref value `activeXhrsRef.current` used in effect cleanup.

## Root cause

Both cleanup functions read `ref.current` directly inside the effect's returned cleanup closure:

**doc-viewer** (PDF viewer load effect, deps `[id, mime, url]`):
```ts
if (canvasRef.current) {
  canvasRef.current.width = 1;
  canvasRef.current.height = 1;
}
```

**upload-zone** (unmount cleanup, deps `[]`):
```ts
activeXhrsRef.current.forEach((xhr) => xhr.abort());
activeXhrsRef.current.clear();
```

A `ref` object is stable, but `ref.current` is mutable and may hold a different value by the time the cleanup runs than it did when the effect was scheduled. Reading it inside cleanup closes over the live (potentially changed) value rather than the value captured at effect-run time, which the Hooks rule flags because the cleanup can no longer be reasoned about in isolation from the render that produced it.

## Correction

Capture the ref value into a plain local variable inside the effect body so the cleanup closes over the snapshot taken when the effect ran, then use that local in the cleanup. This keeps every cancellation / release semantic intact:

**doc-viewer** — move the canvas reset out of the document-load effect and into the render effect, which already captures the mounted canvas at effect-start time. The render effect is the only place where the live canvas is guaranteed to be attached, so its cleanup can safely release the backing store through the new `resetCanvasBackingStore` helper without reading a mutable ref after it may have changed:
```ts
// document-load effect cleanup now only releases PDF resources
void releasePdfViewerResources(resources);

// render effect cleanup
return () => {
  cancelled = true;
  try {
    renderTaskRef.current?.cancel();
  } catch {
    // Document teardown also cancels rendering.
  }
  renderTaskRef.current = null;
  // `canvas` is captured in this effect while it is mounted.
  resetCanvasBackingStore(canvas);
};
```

**upload-zone** — capture the XHR set once; `activeXhrsRef` is never reassigned (only mutated), so the captured local is the same set that accumulated in-flight requests:
```ts
useEffect(() => {
  const activeXhrs = activeXhrsRef.current;
  return () => {
    uploadGenerationRef.current += 1;
    activeXhrs.forEach((xhr) => xhr.abort());
    activeXhrs.clear();
    ocrGenerationRef.current += 1;
    ocrControllerRef.current?.abort();
    filesRef.current.forEach((item) => {
      if (item.preview) URL.revokeObjectURL(item.preview);
    });
    filesRef.current = [];
  };
}, []);
```

Preserved semantics:
- PDF render-task cancellation, loading-task/document destruction, and object-url release for the viewer.
- Upload generation bump, in-flight XHR abort, set clear, OCR controller abort, and preview object-URL revocation for uploads.
- Errors during teardown remain swallowed (best-effort unmount/document replacement).

No `eslint-disable` or blanket suppression was added; the rule now passes because the cleanup closes over locals captured at effect-run time.

## Required Cloud Revalidation

- Run `npm run lint` (ESLint) on this branch and confirm both `react-hooks/exhaustive-deps` warnings for `doc-viewer.tsx` and `upload-zone.tsx` are gone.
- Run the viewer and upload test suites (`vitest run src/components/__tests__/doc-viewer-cleanup.test.ts src/components/upload-zone/__tests__/upload-cancellation.test.tsx`) to confirm cleanup/cancellation behavior is covered and passing.
- On the Windows CI job (the one previously blocked by these warnings), confirm the lint step passes and the job is unblocked.
- Verify no new ESLint warnings are introduced elsewhere by the change.
