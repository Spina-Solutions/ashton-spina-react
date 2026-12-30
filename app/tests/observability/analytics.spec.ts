import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { buildConsent, hasAnalyticsConsent, isConsentChoiceCurrent, parseConsentFromCookieString, CONSENT_POLICY_VERSION } from "../../utils/consent/consent";
import { isPrivatePath, pageTemplateForPath } from "../../utils/analytics/page-template";
import { cleanParams, resetTrackEventRateLimitForTests, trackEventRouter } from "../../server/analytics/track-event-route";
import { createMemoryProductEventStore, newEventId, setProductEventStoreForTests, type ProductEventRow } from "../../server/analytics/product-events-store";
import { actorLabel, getFunnel, getTrafficSummary, getWebVitals, queryProductEvents } from "../../server/analytics/reports";

const ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const consentCookie = (analytics: boolean) => `as_consent=${encodeURIComponent(JSON.stringify(buildConsent(analytics, ID, new Date("2026-12-01T10:00:00Z"))))}`;

describe("consent cookie", () => {
  it("round-trips and gates on analytics", () => {
    const yes = parseConsentFromCookieString(`other=1; ${consentCookie(true)}`);
    expect(yes).toMatchObject({ v: 1, id: ID, analytics: true, p: CONSENT_POLICY_VERSION });
    expect(hasAnalyticsConsent(yes)).toBe(true);
    expect(isConsentChoiceCurrent(yes)).toBe(true);
    expect(hasAnalyticsConsent(parseConsentFromCookieString(consentCookie(false)))).toBe(false);
  });

  it("rejects malformed or foreign values", () => {
    expect(parseConsentFromCookieString("as_consent=notjson")).toBeNull();
    expect(parseConsentFromCookieString(`as_consent=${encodeURIComponent(JSON.stringify({ v: 1, analytics: true }))}`)).toBeNull();
    expect(parseConsentFromCookieString(`jc_consent_v1=${encodeURIComponent(JSON.stringify({ v: 1, analytics: true, updatedAt: "x" }))}`)).toBeNull();
  });

  it("asks again when the policy moved on", () => {
    expect(isConsentChoiceCurrent({ ...buildConsent(true, ID), p: "2026-01-01" })).toBe(false);
  });
});

describe("page templates", () => {
  it.each([
    ["/", "home"],
    ["/travel", "travel"],
    ["/consulting/", "consulting"],
    ["/consulting/smg-real-estate", "case-study"],
    ["/media", "writing"],
    ["/media/some-article", "article"],
    ["/ledger", "private"],
    ["/recordings?day=2026-12-30", "private"],
    ["/not-a-page", "other"],
    ["/privacy?x=1", "privacy"],
  ])("%s is %s", (path, template) => expect(pageTemplateForPath(path)).toBe(template));

  it("knows the private pages, and only those", () => {
    expect(["/ledger", "/ledger/x", "/recordings"].every(isPrivatePath)).toBe(true);
    expect(["/", "/ledgers", "/media/ledger"].some(isPrivatePath)).toBe(false);
  });
});

describe("POST /api/track-event", () => {
  const app = new Hono().route("/api/track-event", trackEventRouter);
  const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
  let store: ReturnType<typeof createMemoryProductEventStore>;
  const post = (body: unknown, cookie: string, ua = CHROME) =>
    app.request("/api/track-event", {
      method: "POST",
      headers: { "content-type": "text/plain", "user-agent": ua, cookie, "cloudfront-viewer-country": "FI" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  beforeEach(() => {
    resetTrackEventRateLimitForTests();
    store = createMemoryProductEventStore();
    setProductEventStoreForTests(store);
  });

  it("stores an event under the visitor id with device, country and cleaned params", async () => {
    const cookie = `${consentCookie(true)}; as_sid=11111111-2222-4333-8444-555555555555; as_aid=99999999-2222-4333-8444-555555555555`;
    const res = await post({ eventName: "page_view", params: { path: "/travel?token=x", template: "travel", note: "mail me at a@b.fi", nested: { x: 1 } } }, cookie);
    expect(res.status).toBe(204);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      bucketKey: "visitor:99999999-2222-4333-8444-555555555555",
      eventName: "page_view",
      sessionId: "11111111-2222-4333-8444-555555555555",
      signedIn: false,
      countryCode: "FI",
      deviceFormFactor: "desktop",
      params: { path: "/travel", template: "travel", note: "mail me at [email]" },
    });
    expect(store.rows[0]!.params).not.toHaveProperty("nested");
  });

  it("records nothing without consent, for bots, or without any id", async () => {
    await post({ eventName: "page_view" }, `${consentCookie(false)}; as_sid=11111111-2222-4333-8444-555555555555`);
    await post({ eventName: "page_view" }, "as_sid=11111111-2222-4333-8444-555555555555");
    await post({ eventName: "page_view" }, `${consentCookie(true)}; as_sid=11111111-2222-4333-8444-555555555555`, "Googlebot/2.1 (+http://www.google.com/bot.html)");
    await post({ eventName: "page_view" }, consentCookie(true));
    expect(store.rows).toHaveLength(0);
  });

  it("rejects malformed bodies and bad event names", async () => {
    expect((await post("{nope", consentCookie(true))).status).toBe(400);
    expect((await post({ eventName: "Bad Name" }, consentCookie(true))).status).toBe(400);
  });

  it("limits params", () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(cleanParams(many))).toHaveLength(40);
    expect(cleanParams({ s: "x".repeat(500) }).s).toHaveLength(200);
  });
});

describe("reports", () => {
  const NOW = new Date("2026-12-01T12:00:00Z");
  function row(over: Partial<ProductEventRow> & Pick<ProductEventRow, "bucketKey" | "eventName">, at = NOW): ProductEventRow {
    return { eventId: newEventId(at), dayBucket: at.toISOString().slice(0, 10), timestamp: at.toISOString(), params: {}, signedIn: false, ttl: 0, ...over };
  }
  let store: ReturnType<typeof createMemoryProductEventStore>;

  beforeEach(async () => {
    store = createMemoryProductEventStore();
    const t = (s: number) => new Date(NOW.getTime() - 3_600_000 + s * 1000);
    for (const r of [
      row({ bucketKey: "visitor:a", sessionId: "s1", eventName: "session_started", params: { referrer_host: "www.google.com", template: "home" }, countryCode: "FI", deviceFormFactor: "phone" }, t(1)),
      row({ bucketKey: "visitor:a", sessionId: "s1", eventName: "page_view", params: { path: "/", template: "home" } }, t(2)),
      row({ bucketKey: "visitor:a", sessionId: "s1", eventName: "run_started", params: { language: "fi" } }, t(3)),
      row({ bucketKey: "visitor:a", sessionId: "s1", eventName: "run_ended", params: { wave: 4 } }, t(4)),
      row({ bucketKey: "user:auth0|x", sessionId: "s2", signedIn: true, eventName: "session_started", params: { utm_source: "newsletter", utm_medium: "email" } }, t(5)),
      row({ bucketKey: "user:auth0|x", sessionId: "s2", signedIn: true, eventName: "run_started", params: {} }, t(6)),
      row({ bucketKey: "user:auth0|x", sessionId: "s2", eventName: "web_vitals", params: { name: "LCP", value: 5000, template: "travel", rating: "poor", lcp_target: "canvas#pk-sky" } }, t(7)),
      row({ bucketKey: "visitor:a", sessionId: "s1", eventName: "web_vitals", params: { name: "LCP", value: 1200, template: "travel", rating: "good" } }, t(8)),
    ]) await store.put(r);
  });

  it("summarises traffic by day and channel", async () => {
    const r = await getTrafficSummary({ days: 1 }, store, NOW);
    expect(r.series[0]).toMatchObject({ day: "2026-12-01", visits: 2, visitsStarted: 2, visitors: 2, signedInVisitors: 1, pageViews: 1 });
    expect(r.visitsBy.channel.map((c) => c.key).sort()).toEqual(["email", "search"]);
  });

  it("builds an ordered funnel", async () => {
    const f = await getFunnel({ steps: ["session_started", "run_started", "run_ended"], days: 1 }, store, NOW);
    expect(f.steps.map((s) => s.visitors)).toEqual([2, 2, 1]);
    expect(f.steps[2]!.ofFirst).toBe(50);
  });

  it("rates web vitals at p75 and names the poor elements", async () => {
    const v = await getWebVitals({ days: 1 }, store, NOW);
    expect(v.rows[0]).toMatchObject({ metric: "LCP", template: "travel", samples: 2, rating: "poor", poorPct: 50 });
    expect(v.rows[0]!.poorElements[0]).toEqual({ key: "canvas#pk-sky", count: 1 });
  });

  it("never shows an account id, only a hashed actor label", async () => {
    const q = await queryProductEvents({ days: 1, eventName: "run_started" }, store, NOW);
    expect(JSON.stringify(q)).not.toContain("auth0|x");
    const label = actorLabel("user:auth0|x");
    expect(label).toMatch(/^user:[0-9a-f]{10}$/);
    expect((await queryProductEvents({ days: 1, actor: label }, store, NOW)).matched).toBe(3);
  });
});
