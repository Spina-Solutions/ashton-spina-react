import { describe, expect, it } from "vitest";
import { createMemoryArrivalDayStore, type ArrivalDay } from "../../server/analytics/arrival-days";
import { createMemoryConsentTallyStore } from "../../server/analytics/consent-tally";
import { getGrowthDays, type GrowthSources } from "../../server/analytics/growth-days";
import { createMemoryProductEventStore, newEventId, type ProductEventRow } from "../../server/analytics/product-events-store";

const NOW = new Date("2026-12-10T12:00:00Z");
const row = (at: string, sessionId: string, eventName: string, params: ProductEventRow["params"] = {}): ProductEventRow => ({
  bucketKey: `visitor:${sessionId}`, eventId: newEventId(new Date(at)), dayBucket: at.slice(0, 10), timestamp: at,
  eventName, params, sessionId, countryCode: "FI", deviceFormFactor: "phone", signedIn: false, ttl: 0,
});

async function sources(): Promise<GrowthSources> {
  const events = createMemoryProductEventStore();
  const tallies = createMemoryConsentTallyStore();
  for (const r of [
    row("2026-12-10T08:00:00Z", "a", "session_started", { template: "home", referrer_host: "google.com" }),
    row("2026-12-10T08:00:01Z", "a", "page_view"),
    row("2026-12-10T08:01:00Z", "a", "page_view"),
    row("2026-12-10T09:00:00Z", "b", "session_started", { template: "travel" }),
    row("2026-12-10T09:00:01Z", "b", "page_view"),
    // Began the day before: its views count, the visit does not.
    row("2026-12-10T00:01:00Z", "c", "page_view"),
    row("2026-12-08T09:00:00Z", "d", "session_started", { template: "travel" }),
  ]) await events.put(r);
  for (const outcome of ["shown", "shown", "shown", "allow", "decline"] as const) await tallies.increment("2026-12-10", "web", outcome, NOW);
  await tallies.increment("2026-12-08", "web", "shown", NOW);
  return { events, tallies, arrivals: createMemoryArrivalDayStore() };
}

describe("getGrowthDays", () => {
  it("adds the visits nobody can see to the ones that said yes", async () => {
    const report = await getGrowthDays({ days: 3, group: "door" }, await sources(), NOW);
    expect(report.group).toBe("door");
    expect(report.days.map((d) => d.day)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
    expect(report.days[2]).toEqual({
      day: "2026-12-10", missing: false, arrivalsAsOf: NOW.toISOString(), unfiltered: true, arrivals: 4, unconsentedArrivals: 2, sessions: 2, engagedSessions: 1, routeViews: 4,
      arrivalsByGroup: null, sessionsByGroup: { home: 1, travel: 1 }, engagedByGroup: { home: 1 }, events: {},
    });
    // Nobody was asked that day, so nothing is known about who came unseen.
    expect(report.days[1]).toMatchObject({ arrivals: 0, unconsentedArrivals: null });
    expect(report.days[0]).toMatchObject({ arrivals: 2, unconsentedArrivals: 1 });
  });

  it("takes whole days from the server logs and says which earlier days were not filtered", async () => {
    const from = await sources();
    const logged = (day: string, whole: boolean): ArrivalDay => ({
      day, whole, asOf: "2026-12-10T09:40:00.000Z", total: 5, left: { bots: 1, unused: 0, idle: 0, bursts: 0, repeats: 0 },
      groups: { source: { "search/Google": 5 }, door: { home: 5 }, device: { phone: 5 }, browser: { Safari: 5 }, country: { FI: 5 } },
    });
    await from.arrivals.put(logged("2026-12-09", false), NOW);
    await from.arrivals.put(logged("2026-12-10", true), NOW);
    const { days } = await getGrowthDays({ days: 3, group: "browser" }, from, NOW);
    expect(days.map((d) => (d as { unfiltered?: boolean }).unfiltered)).toEqual([true, undefined, undefined]);
    expect(days[2]).toMatchObject({
      arrivalsAsOf: "2026-12-10T09:40:00.000Z", arrivals: 5, sessions: 2, unconsentedArrivals: 3,
      arrivalsByGroup: { Safari: 5 },
    });
    expect(days[1]).toMatchObject({ arrivals: 0, arrivalsByGroup: null });
  });

  it("splits by every group and by source as channel/platform", async () => {
    const from = await sources();
    const last = async (group: "source" | "device" | "browser" | "country") => ((await getGrowthDays({ days: 1, group }, from, NOW)).days[0] as { sessionsByGroup: object }).sessionsByGroup;
    expect(Object.keys(await last("source")).every((k) => k.includes("/"))).toBe(true);
    expect(await last("device")).toEqual({ phone: 2 });
    expect(await last("browser")).toEqual({ unknown: 2 });
    expect(await last("country")).toEqual({ FI: 2 });
  });
});
