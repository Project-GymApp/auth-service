/**
 * Per-origin recovery rate: at most `limit` requests
 * per origin per hour.
 *
 * ponytail: in-memory fixed window, per instance and lost on restart, so the
 * real ceiling is `limit` x instances per hour, reset by every deploy. The
 * origin is the caller's address past the proxies TRUSTED_PROXIES names.
 * Keeping origins in the database to count them would be a store of addresses
 * this service must not have.
 *
 * The per-credential limit is the one that protects a person; it is durable,
 * counted from secret_capabilities (recovery/recovery.service.ts).
 */
const WINDOW_MS = 3_600_000;
const SWEEP_AT = 10_000;

export class OriginRateLimit {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts the request; false once the origin is over its limit for this window. */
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

  /** Until the origin's window ends and it may ask again. */
  retryAfterSeconds(origin: string): number {
    const w = this.windows.get(origin);
    return w ? Math.max(1, Math.ceil((w.start + WINDOW_MS - this.now()) / 1000)) : 1;
  }

  private sweep(t: number): void {
    for (const [origin, w] of this.windows) if (t - w.start >= WINDOW_MS) this.windows.delete(origin);
  }
}
