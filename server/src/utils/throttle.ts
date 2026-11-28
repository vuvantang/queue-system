/**
 * Small in-memory throttling primitives (single process), shared by the
 * print-relay and Socket.IO limits. Both are bounded so a flood of distinct
 * keys cannot grow memory without limit.
 */

/** Sliding-window counter: allow(key) returns false once `max` hits fall inside `windowMs`. */
export function createKeyedLimiter(opts: { windowMs: number; max: number; maxKeys?: number; now?: () => number }) {
  const hits = new Map<string, number[]>();
  const maxKeys = opts.maxKeys ?? 10000;
  const now = opts.now ?? Date.now;

  return function allow(key: string): boolean {
    const t = now();
    const cutoff = t - opts.windowMs;
    let list = hits.get(key);
    if (list) {
      let i = 0;
      while (i < list.length && list[i] <= cutoff) i++;
      if (i > 0) list.splice(0, i);
    } else {
      if (hits.size >= maxKeys) {
        // Drop expired keys first, then the oldest-inserted ones.
        for (const [k, l] of hits) if (l.length === 0 || l[l.length - 1] <= cutoff) hits.delete(k);
        if (hits.size >= maxKeys) {
          const evict = Math.max(1, Math.floor(maxKeys / 10));
          let n = 0;
          for (const k of hits.keys()) { hits.delete(k); if (++n >= evict) break; }
        }
      }
      list = [];
      hits.set(key, list);
    }
    if (list.length >= opts.max) return false;
    list.push(t);
    return true;
  };
}

/** Token bucket: up to `capacity` tokens, refilled at `refillPerSec`. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(private capacity: number, private refillPerSec: number, private now: () => number = Date.now) {
    this.tokens = capacity;
    this.last = now();
  }

  private refill(): void {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSec);
    this.last = t;
  }

  /** Takes one token if available. */
  take(): boolean {
    this.refill();
    if (this.tokens >= 1) { this.tokens -= 1; return true; }
    return false;
  }

  /** Milliseconds until one token will be available (0 if available now). */
  msUntilToken(): number {
    this.refill();
    return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) / this.refillPerSec) * 1000);
  }
}

export function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}
