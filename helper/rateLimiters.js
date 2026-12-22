import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

// IMPORTANT: in express-rate-limit v8 the helper signature is
// `ipKeyGenerator(ip: string, ipv6Subnet?: number)`. It returns the
// IP normalized (IPv6 collapsed to a /56 subnet by default). Pass
// `req.ip` — NOT `(req, res)`. When given the wrong shape the helper
// returns its first argument verbatim, so each request becomes a
// different `req` object → MemoryStore keys by object identity →
// every request gets a fresh bucket and the limiter never trips.
// See `.claude/issues/51.md` for the regression that taught us this.
//
// The three keyGenerator shapes below are named + exported solely so
// the security tests can lock the invariant in place without booting
// the full middleware stack.

export function ipFallbackKey(req) {
  return ipKeyGenerator(req.ip);
}
export function userOrIpKey(req) {
  return req.auth?.userId || ipKeyGenerator(req.ip);
}
export function importerOrIpKey(req) {
  return req.auth?.id || req.auth?.userId || ipKeyGenerator(req.ip);
}
export function apiKeyOrIpKey(req) {
  return req.apiKey?.id || ipKeyGenerator(req.ip);
}

/**
 * Rate limiter for nonce requests (POST /session).
 * 5 requests per minute per IP.
 */
export const nonceRequestLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5,
  message: {
    status: 'error',
    message: 'Too many nonce requests. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Rate limiter for session verification (PUT /session).
 * 10 requests per minute per IP.
 */
export const sessionVerificationLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: {
    status: 'error',
    message: 'Too many authentication attempts. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Write-path limit for v1 broker endpoints (draft/signature/submit/delete).
// Keyed by userId when the request carries a verified session, else by IP.
export const voteWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: userOrIpKey,
  skip: (req) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method),
  message: {
    status: 'error',
    message: 'Too many vote operations. Slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Tight bucket for the compiled-ballot import endpoint. Separate from
// the public-read bucket so a noisy read workload can't starve push
// updates and vice versa. Per-key when authenticated via API key;
// per-user when authenticated via admin JWT.
export const ballotImportLimiter = rateLimit({
  windowMs: Number(process.env.BALLOT_IMPORT_WINDOW_MS) || 60 * 1000,
  max: Number(process.env.BALLOT_IMPORT_MAX) || 30,
  keyGenerator: importerOrIpKey,
  message: {
    status: 'error',
    message: 'Ballot import rate limit exceeded.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-API-key bucket for the public read surface. Honors a per-key override
// stored on ApiKey.rateLimit when set; otherwise uses env defaults or
// 120 requests per minute.
export const publicApiLimiter = rateLimit({
  windowMs: Number(process.env.PUBLIC_API_WINDOW_MS) || 60 * 1000,
  max: (req) => req.apiKey?.rateLimit?.max || Number(process.env.PUBLIC_API_MAX) || 120,
  keyGenerator: apiKeyOrIpKey,
  message: {
    status: 'error',
    message: 'Public API rate limit exceeded for this key.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-IP (or per-user, when authenticated) bucket for anonymous GET
// traffic against the public read surface. Defaults to 120/min — high
// enough that a busy SPA tab is fine, low enough that one shell loop
// can't saturate the connection pool. Authenticated voters bucket by
// userId so a NAT'd corp gateway doesn't spread the limit across
// multiple users.
export const publicGetLimiter = rateLimit({
  windowMs: Number(process.env.PUBLIC_GET_WINDOW_MS) || 60 * 1000,
  max: Number(process.env.PUBLIC_GET_MAX) || 120,
  keyGenerator: userOrIpKey,
  message: {
    status: 'error',
    message: 'Rate limit exceeded',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Tighter bucket for endpoints that run a multi-stage Mongo aggregation
// or a regex scan — these cost more per request, so a smaller window
// keeps a single attacker IP from saturating the DB connection pool.
export const aggregationLimiter = rateLimit({
  windowMs: Number(process.env.AGGREGATION_WINDOW_MS) || 60 * 1000,
  max: Number(process.env.AGGREGATION_MAX) || 30,
  keyGenerator: userOrIpKey,
  message: {
    status: 'error',
    message: 'Rate limit exceeded (aggregation)',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Read-side limiter for GET /api/v0/session. Per-IP because the
// session GET is the canonical "am I logged in?" probe and an attacker
// with a forged JWT could otherwise enumerate every known userId to
// learn login activity. 60/min keeps the SPA quiet and refuses bulk
// enumeration.
export const getSessionLimiter = rateLimit({
  windowMs: Number(process.env.GET_SESSION_WINDOW_MS) || 60 * 1000,
  max: Number(process.env.GET_SESSION_MAX) || 60,
  message: {
    status: 'error',
    message: 'Too many session reads. Slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Guards the surfaces that sit outside /api and so were never in reach
// of the app-wide limiter: server.js's OG image routes and SPA
// fallback, and the root-mounted routes/health.js. One shared,
// hardcoded budget, generous enough for real SPA navigation and
// monitoring traffic.
export const rootLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  message: {
    status: 'error',
    message: 'Too many requests. Slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Baseline per-IP cap applied ahead of every request, on top of the per-router limiters.
export const baselineLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1000,
  message: {
    status: 'error',
    message: 'Too many requests. Slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});
