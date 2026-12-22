const WINDOW_MS = 3_600_000;
const SWEEP_AT = 10_000;

export class OriginRateLimit {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  allow(origin: string): boolean {
    const t = this.now();
    if (this.windows.size >= SWEEP_AT) this.sweep(t);
    const w = this.windows.get(origin);
    if (!w || t - w.start >= WINDOW_MS) {
      this.windows.set(origin, { start: t, count: 1 });
      return true;
    }
    w.count++;
    return w.count <= this.limit;
  }

  retryAfterSeconds(origin: string): number {
    const w = this.windows.get(origin);
    return w ? Math.max(1, Math.ceil((w.start + WINDOW_MS - this.now()) / 1000)) : 1;
  }

  private sweep(t: number): void {
    for (const [origin, w] of this.windows) if (t - w.start >= WINDOW_MS) this.windows.delete(origin);
  }
}
