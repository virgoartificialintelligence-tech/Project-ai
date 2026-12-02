const buckets = new Map<string, { count: number; resetAt: number }>();

/**
 * Upper bound on tracked keys. Without this the Map grows forever: every distinct
 * client IP (or spoofed X-Forwarded-For) would add an entry that is never freed.
 */
const MAX_BUCKETS = 10_000;

/**
 * Drop expired buckets. Sweeping is throttled so a hot path does not pay O(n)
 * on every call, but the throttle is short enough that a burst of expired keys
 * is reclaimed promptly instead of lingering for a full minute.
 */
const SWEEP_INTERVAL_MS = 1_000;
let lastSweep = 0;
function sweep(now: number): void {
  if (now - lastSweep < SWEEP_INTERVAL_MS && buckets.size < MAX_BUCKETS) return;
  lastSweep = now;
  for (const [key, entry] of buckets) {
    if (now >= entry.resetAt) buckets.delete(key);
  }
  // If still full, evict the entries that reset soonest to keep memory bounded.
  if (buckets.size >= MAX_BUCKETS) {
    const sorted = [...buckets.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
    for (const [key] of sorted.slice(0, sorted.length - MAX_BUCKETS + 1)) {
      buckets.delete(key);
    }
  }
}

export function checkRateLimit(
  key: string,
  limit = 60,
  windowMs = 60_000
): { allowed: boolean; remaining: number; resetInSec: number } {
  const now = Date.now();
  sweep(now);
  const entry = buckets.get(key);
  if (!entry || now >= entry.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, resetInSec: Math.ceil(windowMs / 1000) };
  }
  if (entry.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      resetInSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, limit - entry.count),
    resetInSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
  };
}

/** Exposed for tests and diagnostics. */
export function rateLimitBucketCount(): number {
  return buckets.size;
}

export function resetRateLimits(): void {
  buckets.clear();
  lastSweep = 0;
}

/** Forces an immediate sweep of expired buckets (used by tests and maintenance). */
export function sweepRateLimits(now = Date.now()): void {
  lastSweep = 0;
  sweep(now);
}

export function getClientIp(req: {
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
}): string {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].trim();
  }
  return req.ip || 'anonymous';
}
