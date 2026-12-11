# Backend fix log — document archive streaming lifecycle

Scope: `src/app/api/documents/bulk-download/route.ts`, `src/app/api/documents/export-selected/route.ts` (+ `xlsx.ts` used by the latter) and their tests. Audit references: `docs/ENGINEERING_AUDIT.md` E-01, `docs/SECURITY_AUDIT.md` S-08 (baseline `c26e1ec`, v1.1.0).

## Defect

Both ZIP routes called `await archive.finalize()` before returning the response whose body is the archive piped into an unconsumed `PassThrough`. In archiver 8.0.0, `finalize()` returns a promise that settles on the format module's `end`, which only fires once every byte has been pushed downstream. With no consumer attached yet, the `PassThrough` (16 KiB high-water mark) pauses the archive `Transform`, whose own buffers (1 MiB per side) then fill, so the archive stalls mid-write, `finalize()` never settles, and the request handler never returns: a backpressure deadlock that holds the handler, the heap, and every open document file descriptor — repeatable per request, i.e. resource exhaustion.

A second, related lifecycle bug sat in the in-memory XLSX builder the export route awaits: `buildXlsxBuffer` destroyed its collecting `PassThrough` without the error on archive failure, so neither `end` nor `error` fired and the promise it awaits stayed pending forever — the same hang, one level down.

## Root cause

Finalization was treated as a step to complete *inside* the handler instead of an asynchronous operation driven by the response consumer. Awaiting it couples the handler's return to full consumption of a stream nobody is reading yet.

## Correction

- Pipe first, append entries, then start finalization fire-and-forget with error propagation: `void archive.finalize().catch((error) => stream.destroy(error))`, and return the `PassThrough` immediately as the response body. (This part was already present at branch HEAD via `ddc3518`; verified against archiver 8.0.0's published `finalize()` implementation.)
- This change adds: `stream.once("close", () => archive.abort())` in both routes so a client that disconnects before consuming the archive stops the archiver queue instead of writing remaining entries into a dead stream (`abort()` is a no-op once the archive is finalized, so completed downloads are unaffected).
- This change fixes `export-selected/xlsx.ts` to `pass.destroy(error)` on archive error, so the awaited in-memory finalization rejects and the route fails explicitly instead of hanging forever.
- Archive and source-file errors still destroy the response stream with the original error, so consumers see a failed response, never a truncated valid-EOF ZIP.

## Behavior preserved

Authentication (403 unauthenticated), body/ids validation (400), the 50-document cap, the shared `loadAccessibleDocs` permission gate with its 404/403 distinction and non-revealing `skipped` count, audit logging, zip-slip-safe unique entry names, response headers, and the manifest-first entry order are all unchanged.

## Regression tests added

- `bulk-download/__tests__/route.test.ts`: POST with one 8 MiB incompressible document resolves to a 200 ZIP within 5 s **while the body is still unconsumed** (an awaited `finalize()` deadlocks at this size), then the consumed archive's single entry hash matches the payload.
- `export-selected/__tests__/route.test.ts`: same contract — 8 MiB incompressible payload, POST resolves unconsumed within 5 s, then `documents/big.bin` in the consumed archive is byte-identical.
- `bulk-download/__tests__/route.test.ts` and `export-selected/__tests__/route.test.ts`: cancelling the unread response body exercises the new `stream.once("close")` path and must not hang the route.
- `export-selected/__tests__/xlsx-error.test.ts`: a mocked archive failure must reject `buildXlsxBuffer` instead of leaving the awaited promise pending forever.

Per task constraints, no local build or test run was performed; these tests are written, not executed, and no test results are claimed.

## Required cloud validation (GitHub-hosted runners, per E-01/S-08)

- Download a 1 MiB incompressible archive and a 50-document archive through both endpoints under explicit runner timeouts; assert completion, a valid central directory, and every payload hash.
- Abort a large download mid-stream and confirm the server releases the archiver (no unbounded queue growth / fd leak).
- Re-run the full route test suites (`vitest run src/app/api/documents`) on the runner and record pass/fail evidence before this is marked verified.
