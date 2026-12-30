/**
 * Arrivals per day, in the shape that jobcrawls' `get_growth_days` answers with, so that one reader
 * (GTM Engine) can take the same report from every site. Read only, totals only: no visitor or
 * address leaves here.
 *
 *   sessions          visits that began that day by visitors who accepted analytics
 *   arrivals          everyone who came, from the CDN's logs, which need no consent and leave
 *                     programs out (server-arrivals.ts). `arrivalsByGroup` splits them. Still "at least".
 *   unconsentedArrivals  arrivals less the accepted visits.
 *   sessionsByGroup   covers accepted visits only.
 *
 * Days without a whole day of logs fall back to the cookie banner's anonymous tally (consent-tally.ts):
 * arrivals are then the accepted visits and the banners not answered with a yes, with no split. Those
 * days say `unfiltered: true` until the day the logs began. A day before the banner has no count.
 */
import { classifyTrafficSource, trafficSourceKey } from "../../utils/analytics/traffic-source";
import { ARRIVAL_GROUPS, type ArrivalGroup } from "./server-arrivals";
import { getArrivalDayStore, type ArrivalDayStore } from "./arrival-days";
import { getConsentRate, getConsentTallyStore, type ConsentTallyStore } from "./consent-tally";
import { getProductEventStore, type ProductEventRow, type ProductEventStore } from "./product-events-store";
import { lastDays, MAX_ROWS_PER_DAY } from "./reports";

export const GROWTH_GROUPS = ARRIVAL_GROUPS;
export type GrowthGroup = ArrivalGroup;

const ENGAGED_MS = 10_000;

export interface GrowthSources {
  events: ProductEventStore;
  tallies: ConsentTallyStore;
  arrivals: ArrivalDayStore;
}
const live = (): GrowthSources => ({
  events: getProductEventStore(),
  tallies: getConsentTallyStore(),
  arrivals: getArrivalDayStore(),
});

function keyOf(row: ProductEventRow, group: GrowthGroup): string {
  switch (group) {
    case "source": {
      const source = classifyTrafficSource(row.params);
      return trafficSourceKey(source.channel, source.platform);
    }
    case "door":
      return typeof row.params.template === "string" && row.params.template ? row.params.template : "unknown";
    case "device":
      return row.deviceFormFactor || "unknown";
    case "browser":
      return row.browser || "unknown";
    case "country":
      return row.countryCode || "unknown";
  }
}

/** The visits that began in these rows, each with its first event and whether the visitor stayed. */
function visitsIn(rows: ProductEventRow[]) {
  const visits = new Map<string, { first: ProductEventRow; views: number; ms: number }>();
  for (const r of rows) {
    if (r.eventName === "session_started" && r.sessionId && !visits.has(r.sessionId)) {
      visits.set(r.sessionId, { first: r, views: 0, ms: 0 });
    }
  }
  for (const r of rows) {
    const visit = r.sessionId ? visits.get(r.sessionId) : undefined;
    if (!visit) continue;
    if (r.eventName === "page_view") visit.views += 1;
    if (r.eventName === "page_dwell" && typeof r.params.visible_ms === "number") visit.ms += r.params.visible_ms;
  }
  return [...visits.values()].map((v) => ({ first: v.first, engaged: v.views > 1 || v.ms >= ENGAGED_MS }));
}

const tally = (keys: string[]) => {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  return out;
};

export async function getGrowthDays(params: { days?: number; group?: GrowthGroup }, from: GrowthSources = live(), now = new Date()) {
  const group = params.group ?? "source";
  const days = lastDays(params.days ?? 7, now);
  const today = days[days.length - 1]!;
  const [events, consent, counted, began] = await Promise.all([
    Promise.all(days.map((d) => from.events.listDay(d, MAX_ROWS_PER_DAY))),
    getConsentRate({ days: days.length }, from.tallies, now),
    from.arrivals.read(days[0]!, today),
    from.arrivals.first(),
  ]);
  return {
    group,
    days: days.map((day, i) => {
      const rows = events[i]!;
      // A day that was cut short would look like a quiet one.
      if (rows.length >= MAX_ROWS_PER_DAY) return { day, missing: true };
      const visits = visitsIn(rows);
      const asked = consent.series[i]!;
      const unseen = asked.shown + asked.allow + asked.decline === 0 ? null : Math.max(0, asked.shown - asked.allow);
      const engaged = visits.filter((v) => v.engaged);
      let arrivals = visits.length + (unseen ?? 0);
      let byGroup: Record<string, number> | null = null;
      let asOf = now.toISOString();
      const log = counted.find((c) => c.day === day && c.whole);
      if (log) {
        // The log can miss a visit that said yes, never the other way round.
        arrivals = Math.max(log.total, visits.length);
        byGroup = { ...log.groups[group] };
        asOf = log.asOf;
      }
      const unfiltered = !log && unseen !== null && (began === null || day <= began);
      return {
        day,
        missing: false,
        ...(day === today ? { arrivalsAsOf: asOf } : {}),
        ...(unfiltered ? { unfiltered } : {}),
        arrivals,
        unconsentedArrivals: log ? arrivals - visits.length : unseen,
        sessions: visits.length,
        engagedSessions: engaged.length,
        routeViews: rows.filter((r) => r.eventName === "page_view").length,
        arrivalsByGroup: byGroup,
        sessionsByGroup: tally(visits.map((v) => keyOf(v.first, group))),
        engagedByGroup: tally(engaged.map((v) => keyOf(v.first, group))),
        events: {},
      };
    }),
  };
}
