/**
 * POST /api/client-error: the first-party error beacon (spec 14, B1/B2). Browsers send reports with
 * navigator.sendBeacon (utils/errors/error-reporter.ts). Ported from jobcrawls. The route validates, filters, drops
 * crawlers, stamps what only the server knows (device from the User-Agent, page template, receive
 * time) and puts the report on the SQS queue; lambda/errorProcessor.ts does the rest. In local dev
 * it is processed inline (server/errors/enqueue-error-report.ts).
 *
 * Consent: reports are accepted without analytics consent, but a report whose consent cookie says
 * no loses its session id. A missing cookie proves nothing.
 *
 * Fire-and-forget like /api/track-event: every outcome a beacon cannot act on is a 204, only
 * malformed (400), oversize (413) and rate-limited (429) requests say otherwise. Sets no cookies and
 * stores no IP: the IP is only the key of a transient in-memory token bucket.
 */
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { clientIpOf } from "../client-ip";
import { ERROR_REPORT_MAX_BODY_BYTES, parseErrorReport, utf8ByteLength } from "../../utils/errors/error-report";
import { shouldDropErrorReport } from "../../utils/errors/error-filters";
import { pageTemplateForPath } from "../../utils/analytics/page-template";
import { hasAnalyticsConsent, parseConsentFromCookieString } from "../../utils/consent/consent";
import type { QueuedErrorReport } from "./types";
import { enqueueErrorReport } from "./enqueue-error-report";
import { parseUserAgentBrowser } from "../user-agent";

// ---------------------------------------------------------------------------
// Rate limiter: per-IP token bucket, in-process (this repo has no shared limiter; same approach as
// track-event.ts). A page load may send 10 reports, so the burst is 20 and it refills 10 a minute.
// ---------------------------------------------------------------------------

const BUCKET_CAPACITY = 20;
const REFILL_PER_MS = 10 / 60_000;

interface TokenBucket {
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, TokenBucket>();

export function takeToken(ip: string, now: number = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
  if (buckets.size > 5000) {
    for (const [key, b] of buckets) if (now - b.updatedAt > 10 * 60_000) buckets.delete(key);
  }
  const bucket = buckets.get(ip) ?? { tokens: BUCKET_CAPACITY, updatedAt: now };
  bucket.tokens = Math.min(BUCKET_CAPACITY, bucket.tokens + (now - bucket.updatedAt) * REFILL_PER_MS);
  bucket.updatedAt = now;
  if (bucket.tokens < 1) {
    buckets.set(ip, bucket);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / REFILL_PER_MS / 1000)) };
  }
  bucket.tokens -= 1;
  buckets.set(ip, bucket);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetClientErrorRateLimitsForTests(): void {
  buckets.clear();
}

export const clientErrorRouter = new Hono();

clientErrorRouter.post("/", async (c) => {
  // The IP is only a transient bucket key below: never logged, never stored.
  const ip = clientIpOf((name) => c.req.header(name));
  const limit = takeToken(ip);
  if (!limit.allowed) return c.json({ error: "rate_limited" }, 429, { "Retry-After": String(limit.retryAfterSeconds) });

  const declared = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > ERROR_REPORT_MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);

  let raw: unknown;
  try {
    // sendBeacon may arrive as text/plain, so read text and parse it ourselves.
    const body = await c.req.text();
    if (utf8ByteLength(body) > ERROR_REPORT_MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);
    raw = JSON.parse(body);
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }

  const parsed = parseErrorReport(raw);
  if (!parsed.ok) return c.json({ error: "invalid_request" }, 400);
  const report = parsed.report;

  if (shouldDropErrorReport(report)) return c.body(null, 204);

  const ua = parseUserAgentBrowser(c.req.header("user-agent") ?? "");
  if (ua.isBot) return c.body(null, 204);

  // The session id needs analytics consent. The client attaches it only with consent; if the
  // cookie that reaches us says no, the report is kept without it.
  const consent = parseConsentFromCookieString(c.req.header("cookie"));
  if (consent && !hasAnalyticsConsent(consent)) delete report.sessionId;

  const queued: QueuedErrorReport = {
    ...report,
    eventId: randomUUID(),
    receivedAt: new Date().toISOString(),
    origin: report.source === "static" ? "static" : report.source === "mobile" ? "mobile" : "browser",
    browser: ua.browser,
    platform: ua.platform || undefined,
    deviceFormFactor: ua.deviceFormFactor,
    pageTemplate: pageTemplateForPath(report.path),
  };
  await enqueueErrorReport(queued);
  return c.body(null, 204);
});
