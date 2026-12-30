import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  consentTallyRouter,
  createMemoryConsentTallyStore,
  getConsentRate,
  parseTallyBody,
  resetConsentTallyRateLimitForTests,
  setConsentTallyStoreForTests,
} from "../../server/analytics/consent-tally";
import { createMemoryProductEventStore, setProductEventStoreForTests } from "../../server/analytics/product-events-store";
import { getTrafficSummary } from "../../server/analytics/reports";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

describe("parseTallyBody", () => {
  it("takes an outcome and a surface, web by default", () => {
    expect(parseTallyBody('{"outcome":"shown"}')).toEqual({ outcome: "shown", surface: "web" });
    expect(parseTallyBody('{"outcome":"allow","surface":"web"}')).toEqual({ outcome: "allow", surface: "web" });
  });

  it("refuses anything else", () => {
    expect(parseTallyBody('{"outcome":"maybe"}')).toBeNull();
    expect(parseTallyBody('{"outcome":"shown","surface":"tv"}')).toBeNull();
    expect(parseTallyBody("not json")).toBeNull();
    expect(parseTallyBody(JSON.stringify({ outcome: "shown", pad: "x".repeat(300) }))).toBeNull();
  });
});

describe("POST /api/consent-tally", () => {
  const app = new Hono().route("/api/consent-tally", consentTallyRouter);
  let tallies: ReturnType<typeof createMemoryConsentTallyStore>;
  let events: ReturnType<typeof createMemoryProductEventStore>;
  const post = (body: unknown, ua = CHROME, headers: Record<string, string> = {}) =>
    app.request("/api/consent-tally", {
      method: "POST",
      headers: { "content-type": "text/plain", "user-agent": ua, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  beforeEach(() => {
    tallies = createMemoryConsentTallyStore();
    events = createMemoryProductEventStore();
    setConsentTallyStoreForTests(tallies);
    setProductEventStoreForTests(events);
    resetConsentTallyRateLimitForTests();
  });

  it("counts every answer without consent, a cookie or an id", async () => {
    expect((await post({ outcome: "shown" })).status).toBe(204);
    expect((await post({ outcome: "shown" })).status).toBe(204);
    expect((await post({ outcome: "decline" })).status).toBe(204);
    expect((await post({ outcome: "allow" }, CHROME, { cookie: "as_sid=should-be-ignored" })).status).toBe(204);
    const today = new Date().toISOString().slice(0, 10);
    expect(tallies.rows.get(`${today}#web`)).toEqual({ day: today, surface: "web", shown: 2, allow: 1, decline: 1 });
    // Nothing goes into the event log, so visits and visitors are untouched.
    expect(events.rows).toHaveLength(0);
  });

  it("drops bots and refuses bad bodies", async () => {
    expect((await post({ outcome: "shown" }, GOOGLEBOT)).status).toBe(204);
    expect(tallies.rows.size).toBe(0);
    expect((await post({ outcome: "nope" })).status).toBe(400);
  });

  it("rate-limits one address", async () => {
    const ip = { "x-forwarded-for": "203.0.113.9" };
    for (let i = 0; i < 30; i++) expect((await post({ outcome: "shown" }, CHROME, ip)).status).toBe(204);
    expect((await post({ outcome: "shown" }, CHROME, ip)).status).toBe(429);
  });
});

describe("getConsentRate", () => {
  it("adds up days and surfaces and works out the rates", async () => {
    const tallies = createMemoryConsentTallyStore();
    const now = new Date("2026-12-10T12:00:00Z");
    const add = async (day: string, surface: "web", outcome: "shown" | "allow" | "decline", n: number) => {
      for (let i = 0; i < n; i++) await tallies.increment(day, surface, outcome, now);
    };
    await add("2026-12-09", "web", "shown", 8);
    await add("2026-12-09", "web", "allow", 2);
    await add("2026-12-09", "web", "decline", 3);
    await add("2026-12-10", "web", "shown", 2);
    await add("2026-12-10", "web", "allow", 2);
    await add("2026-11-01", "web", "shown", 50); // outside the period

    const r = await getConsentRate({ days: 7 }, tallies, now);
    expect(r.series).toHaveLength(7);
    expect(r.total).toMatchObject({ shown: 10, allow: 4, decline: 3, answered: 7, noAnswer: 3, optInRate: 40, allowOfAnswered: 57.1 });
    expect(r.bySurface.web).toMatchObject({ shown: 10, optInRate: 40 });
    expect(r.series.find((d) => d.day === "2026-12-09")).toMatchObject({ shown: 8, noAnswer: 3 });
    expect(r.series[0]).toMatchObject({ day: "2026-12-04", shown: 0, optInRate: null });
  });

  it("never reports a negative no-answer count", async () => {
    const tallies = createMemoryConsentTallyStore();
    const now = new Date("2026-12-10T12:00:00Z");
    await tallies.increment("2026-12-10", "web", "allow", now);
    const r = await getConsentRate({ days: 1 }, tallies, now);
    expect(r.total).toMatchObject({ shown: 0, allow: 1, noAnswer: 0, optInRate: null, allowOfAnswered: 100 });
  });
});

describe("tally rows stay out of the event reports", () => {
  it("a traffic summary over an empty event log stays empty", async () => {
    const events = createMemoryProductEventStore();
    const summary = await getTrafficSummary({ days: 1 }, events);
    expect(summary.distinctVisitorsInPeriod).toBe(0);
  });
});
