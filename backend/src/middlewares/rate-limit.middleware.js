/**
 * rate-limit.middleware.js — Lightweight in-memory sliding-window IP rate limiter
 *
 * Uses zero external dependencies to protect API and heavy upload/PDF endpoints.
 * ponytail: single-instance Map with periodic prune; replace with Redis store if horizontally scaled.
 */

export function createRateLimiter({ windowMs = 60_000, max = 120, message = 'Too many requests. Please slow down.' } = {}) {
  const hits = new Map();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = hits.get(key);

    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
    }
    entry.count += 1;
    hits.set(key, entry);

    // Prevent unbounded growth across long-lived servers
    if (hits.size > 5000) {
      for (const [k, v] of hits.entries()) {
        if (now > v.resetAt) hits.delete(k);
      }
    }

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));

    if (entry.count > max) {
      return res.status(429).json({ success: false, error: message });
    }
    next();
  };
}
