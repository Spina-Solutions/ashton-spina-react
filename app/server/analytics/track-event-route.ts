/**
 * POST /api/track-event: the product event beacon (utils/analytics/track.ts). Ported from jobcrawls
 * (web-app/server/routes/track-event.ts) without its Discord, door and organisation parts.
 *
 * Fire and forget: every outcome a beacon cannot act on is a 204; only malformed (400), oversize
 * (413) and rate-limited (429) requests say otherwise. Identity is server-derived, never taken from
 * the body: the signed-in account, else the as_aid visitor cookie, else the as_sid session cookie.
 * Those cookies exist only with analytics consent, and a request whose consent cookie says no is
 * dropped. The site has no accounts, so nobody is told apart by name. The IP is only a
 * transient rate-limit key; country comes from CloudFront's viewer header.
 */
import { Hono } from "hono";
import { z } from "zod";
import { clientIpOf } from "../client-ip";
import { parseUserAgentBrowser } from "../user-agent";
import { hasAnalyticsConsent, parseConsentFromCookieString, readCookieValue } from "../../utils/consent/consent";
import { SESSION_ID_COOKIE, VISITOR_ID_COOKIE } from "../../utils/analytics/ids";
import { scrubPii } from "../../utils/errors/error-report-limits";
import { reportError } from "../observability";
import {
  getProductEventStore,
  newEventId,
  productEventTtl,
  type EventParamValue,
  type ProductEventRow,
} from "./product-events-store";

const MAX_BODY_BYTES = 8 * 1024;
const MAX_PARAMS = 40;
const RATE_PER_MINUTE = 120;
const ID = /^[A-Za-z0-9-]{8,64}$/;

const payloadSchema = z.object({
  eventName: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/),
  params: z.record(z.string(), z.unknown()).optional(),
});

/** Flat primitives only, short, scrubbed of emails; paths lose their query string. */
export function cleanParams(raw: Record<string, unknown> | undefined): Record<string, EventParamValue> {
  const out: Record<string, EventParamValue> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (Object.keys(out).length >= MAX_PARAMS) break;
    if (!/^[a-z][a-z0-9_]{0,39}$/i.test(key)) continue;
    if (typeof value === "string") {
      const v = /path$/i.test(key) ? value.split(/[?#]/)[0]! : value;
      out[key] = scrubPii(v).slice(0, 200);
    } else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean" || value === null) out[key] = value;
  }
  return out;
}

const windows = new Map<string, { count: number; start: number }>();
function allow(ip: string, now = Date.now()): boolean {
  if (windows.size > 5000) for (const [k, w] of windows) if (now - w.start > 60_000) windows.delete(k);
  const w = windows.get(ip);
  if (!w || now - w.start >= 60_000) {
    windows.set(ip, { count: 1, start: now });
    return true;
  }
  w.count += 1;
  return w.count <= RATE_PER_MINUTE;
}

export function resetTrackEventRateLimitForTests(): void {
  windows.clear();
}

export const trackEventRouter = new Hono();

trackEventRouter.post("/", async (c) => {
  if (!allow(clientIpOf((name) => c.req.header(name)))) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "60" });

  const declared = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);

  let payload: z.infer<typeof payloadSchema>;
  try {
    // sendBeacon may arrive as text/plain: read text and parse it ourselves.
    const body = await c.req.text();
    if (body.length > MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);
    payload = payloadSchema.parse(JSON.parse(body));
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }

  try {
    const cookieHeader = c.req.header("cookie");
    // The client sends nothing without consent; a "no" that still reaches us is believed.
    if (!hasAnalyticsConsent(parseConsentFromCookieString(cookieHeader))) return c.body(null, 204);

    const ua = parseUserAgentBrowser(c.req.header("user-agent") ?? "");
    if (ua.isBot) return c.body(null, 204);

    const sessionId = readCookieValue(cookieHeader, SESSION_ID_COOKIE) ?? undefined;
    const visitorId = readCookieValue(cookieHeader, VISITOR_ID_COOKIE) ?? undefined;
    const sid = sessionId && ID.test(sessionId) ? sessionId : undefined;
    const vid = visitorId && ID.test(visitorId) ? visitorId : undefined;
    const bucketKey = vid ? `visitor:${vid}` : sid ? `session:${sid}` : null;
    if (!bucketKey) return c.body(null, 204);

    const now = new Date();
    const row: ProductEventRow = {
      bucketKey,
      eventId: newEventId(now),
      dayBucket: now.toISOString().slice(0, 10),
      eventName: payload.eventName,
      timestamp: now.toISOString(),
      params: cleanParams(payload.params),
      sessionId: sid,
      visitorId: vid,
      signedIn: false,
      countryCode: c.req.header("cloudfront-viewer-country") || undefined,
      deviceFormFactor: ua.deviceFormFactor,
      platform: ua.platform || undefined,
      browser: ua.browser || undefined,
      ttl: productEventTtl(now),
    };
    await getProductEventStore().put(row);
    return c.body(null, 204);
  } catch (error) {
    await reportError(error, { area: "track-event", path: "/api/track-event" });
    return c.body(null, 204);
  }
});
