/** Coordinates cancellation and identity for a sequence of search requests. */
export class SearchRequestCoordinator {
  private controller: AbortController | null = null;
  private sequence = 0;

  begin(): { id: number; signal: AbortSignal } {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const id = ++this.sequence;
    return { id, signal: controller.signal };
  }

  isCurrent(id: number): boolean {
    return id === this.sequence;
  }

  finish(id: number): void {
    if (!this.isCurrent(id)) return;
    this.controller = null;
  }

  invalidate(): void {
    this.sequence += 1;
    this.controller?.abort();
    this.controller = null;
  }
}
