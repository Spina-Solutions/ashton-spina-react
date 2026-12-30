/**
 * Read side of the product events (server/mcp/analytics-mcp-tools.ts). Everything is computed on
 * the fly from the ProductEvents DayIndex, one query per day. That is fine at ashtonspina's volume;
 * jobcrawls moved to an hourly S3/Athena export once its tables got big
 * (web-app/lambda/exportProductEventsLake.ts), and that is the next step here if reads get slow.
 *
 * Counting rules (repeated in the tool descriptions):
 *   - Only visitors who accepted analytics are in here at all.
 *   - A "visit" is a distinct as_sid session id; a "visitor" a distinct bucket (account, else
 *     browser), so someone who signs in mid-visit counts as two visitors that day.
 */
import { createHash } from "node:crypto";
import { pageTemplateForPath } from "../../utils/analytics/page-template";
import { classifyTrafficSource, trafficSourceKey } from "../../utils/analytics/traffic-source";
import { VITAL_THRESHOLDS } from "../../utils/analytics/vital-limits";
import { getProductEventStore, type ProductEventRow, type ProductEventStore } from "./product-events-store";

export const MAX_DAYS = 31;
export const MAX_ROWS_PER_DAY = 20_000;

export function lastDays(days: number, now: Date = new Date()): string[] {
  const n = Math.max(1, Math.min(MAX_DAYS, Math.floor(days)));
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i -= 1) out.push(new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

async function loadDays(days: string[], store: ProductEventStore): Promise<Map<string, ProductEventRow[]>> {
  const loaded = await Promise.all(days.map(async (d) => [d, await store.listDay(d, MAX_ROWS_PER_DAY)] as const));
  return new Map(loaded);
}

/** A short stable label for a bucket: never the account id itself. */
export function actorLabel(bucketKey: string): string {
  const kind = bucketKey.split(":")[0] ?? "other";
  return `${kind}:${createHash("sha256").update(bucketKey).digest("hex").slice(0, 10)}`;
}

function bump(map: Record<string, number>, key: string | undefined | null, by = 1): void {
  const k = key || "(none)";
  map[k] = (map[k] ?? 0) + by;
}

function top(map: Record<string, number>, n = 10): Array<{ key: string; count: number }> {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([key, count]) => ({ key, count }));
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

// ── Traffic ──────────────────────────────────────────────────────────────────

export async function getTrafficSummary(params: { days?: number }, store = getProductEventStore(), now = new Date()) {
  const days = lastDays(params.days ?? 7, now);
  const byDay = await loadDays(days, store);
  const channels: Record<string, number> = {};
  const sources: Record<string, number> = {};
  const landing: Record<string, number> = {};
  const countries: Record<string, number> = {};
  const devices: Record<string, number> = {};
  const allVisitors = new Set<string>();
  let truncatedDays = 0;
  const series = days.map((day) => {
    const rows = byDay.get(day) ?? [];
    if (rows.length >= MAX_ROWS_PER_DAY) truncatedDays += 1;
    const visits = new Set<string>();
    const visitors = new Set<string>();
    const signedIn = new Set<string>();
    let pageViews = 0;
    let newVisits = 0;
    for (const r of rows) {
      if (r.sessionId) visits.add(r.sessionId);
      visitors.add(r.bucketKey);
      allVisitors.add(r.bucketKey);
      if (r.signedIn) signedIn.add(r.bucketKey);
      if (r.eventName === "page_view") {
        pageViews += 1;
      }
      if (r.eventName === "session_started") {
        newVisits += 1;
        const src = classifyTrafficSource(r.params);
        bump(channels, src.channel);
        bump(sources, trafficSourceKey(src.channel, src.platform));
        bump(landing, str(r.params.template));
        bump(countries, r.countryCode);
        bump(devices, r.deviceFormFactor);
      }
    }
    return { day, visits: visits.size, visitsStarted: newVisits, visitors: visitors.size, signedInVisitors: signedIn.size, pageViews, events: rows.length };
  });
  return {
    days: days.length,
    distinctVisitorsInPeriod: allVisitors.size,
    series,
    visitsBy: { channel: top(channels), source: top(sources, 15), landingTemplate: top(landing), country: top(countries), device: top(devices) },
    ...(truncatedDays ? { warning: `${truncatedDays} day(s) hit the ${MAX_ROWS_PER_DAY}-event read cap; counts for them are low.` } : {}),
  };
}

export async function getTopPages(params: { days?: number; by?: "path" | "template"; limit?: number }, store = getProductEventStore(), now = new Date()) {
  const days = lastDays(params.days ?? 7, now);
  const byDay = await loadDays(days, store);
  const by = params.by ?? "template";
  const pages = new Map<string, { views: number; visitors: Set<string>; dwellMs: number[] }>();
  for (const rows of byDay.values()) {
    for (const r of rows) {
      if (r.eventName !== "page_view" && r.eventName !== "page_dwell") continue;
      const key = (by === "path" ? str(r.params.path) : str(r.params.template)) ?? "(none)";
      const p = pages.get(key) ?? { views: 0, visitors: new Set<string>(), dwellMs: [] };
      if (r.eventName === "page_view") {
        p.views += 1;
        p.visitors.add(r.bucketKey);
      } else {
        const ms = num(r.params.visible_ms);
        if (ms !== undefined) p.dwellMs.push(ms);
      }
      pages.set(key, p);
    }
  }
  const median = (xs: number[]) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return Math.round(s[Math.floor(s.length / 2)]!);
  };
  const rows = [...pages.entries()]
    .map(([key, p]) => ({ [by]: key, views: p.views, visitors: p.visitors.size, medianVisibleSeconds: median(p.dwellMs) === null ? null : Math.round(median(p.dwellMs)! / 1000) }))
    .sort((a, b) => b.views - a.views)
    .slice(0, Math.min(100, params.limit ?? 25));
  return { days: days.length, by, pages: rows };
}

// ── Events ───────────────────────────────────────────────────────────────────

export async function getEventCounts(params: { days?: number; events?: string[] }, store = getProductEventStore(), now = new Date()) {
  const days = lastDays(params.days ?? 7, now);
  const byDay = await loadDays(days, store);
  const wanted = params.events?.length ? new Set(params.events) : null;
  const totals = new Map<string, { events: number; actors: Set<string> }>();
  const series = days.map((day) => {
    const counts: Record<string, number> = {};
    for (const r of byDay.get(day) ?? []) {
      if (wanted && !wanted.has(r.eventName)) continue;
      bump(counts, r.eventName);
      const t = totals.get(r.eventName) ?? { events: 0, actors: new Set<string>() };
      t.events += 1;
      t.actors.add(r.bucketKey);
      totals.set(r.eventName, t);
    }
    return { day, counts };
  });
  return {
    days: days.length,
    totals: [...totals.entries()].map(([event, t]) => ({ event, events: t.events, visitors: t.actors.size })).sort((a, b) => b.events - a.events),
    series,
  };
}

export interface EventQuery {
  day?: string;
  days?: number;
  eventName?: string;
  sessionId?: string;
  actor?: string;
  paramFilters?: Record<string, string | number | boolean>;
  limit?: number;
}

export async function queryProductEvents(q: EventQuery, store = getProductEventStore(), now = new Date()) {
  const days = q.day ? [q.day] : lastDays(q.days ?? 1, now);
  const byDay = await loadDays(days, store);
  const limit = Math.min(500, q.limit ?? 100);
  const out: unknown[] = [];
  let matched = 0;
  for (const day of [...days].reverse()) {
    const rows = [...(byDay.get(day) ?? [])].reverse();
    for (const r of rows) {
      if (q.eventName && r.eventName !== q.eventName) continue;
      if (q.sessionId && r.sessionId !== q.sessionId) continue;
      if (q.actor && actorLabel(r.bucketKey) !== q.actor) continue;
      if (q.paramFilters && Object.entries(q.paramFilters).some(([k, v]) => r.params[k] !== v)) continue;
      matched += 1;
      if (out.length < limit) {
        out.push({
          at: r.timestamp,
          event: r.eventName,
          actor: actorLabel(r.bucketKey),
          signedIn: r.signedIn,
          sessionId: r.sessionId,
          country: r.countryCode,
          device: r.deviceFormFactor,
          browser: r.browser,
          params: r.params,
        });
      }
    }
  }
  return { days, matched, returned: out.length, events: out };
}

/** Ordered funnel: of the actors who did step 1 in the period, how many went on to each later step, in order. */
export async function getFunnel(params: { steps: string[]; days?: number }, store = getProductEventStore(), now = new Date()) {
  const days = lastDays(params.days ?? 14, now);
  const byDay = await loadDays(days, store);
  const steps = params.steps.slice(0, 8);
  const timeline = new Map<string, ProductEventRow[]>();
  for (const day of days) for (const r of byDay.get(day) ?? []) if (steps.includes(r.eventName)) timeline.set(r.bucketKey, [...(timeline.get(r.bucketKey) ?? []), r]);
  const reached = steps.map(() => 0);
  for (const rows of timeline.values()) {
    rows.sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
    let next = 0;
    for (const r of rows) {
      if (r.eventName === steps[next]) {
        reached[next] += 1;
        next += 1;
        if (next === steps.length) break;
      }
    }
  }
  return {
    days: days.length,
    steps: steps.map((step, i) => ({
      step,
      visitors: reached[i]!,
      ofPrevious: i === 0 || !reached[i - 1] ? null : Math.round((reached[i]! / reached[i - 1]!) * 1000) / 10,
      ofFirst: !reached[0] ? null : Math.round((reached[i]! / reached[0]!) * 1000) / 10,
    })),
  };
}

/** Of the visitors first seen on each day, how many came back on a later day within `returnWithinDays`. */
export async function getRetention(params: { cohortDays?: number; returnWithinDays?: number }, store = getProductEventStore(), now = new Date()) {
  const cohortDays = Math.min(21, params.cohortDays ?? 14);
  const within = Math.min(10, params.returnWithinDays ?? 7);
  const days = lastDays(Math.min(MAX_DAYS, cohortDays + within), now);
  const byDay = await loadDays(days, store);
  const seen = new Map<string, Set<string>>();
  for (const day of days) for (const r of byDay.get(day) ?? []) {
    if (r.bucketKey.startsWith("session:")) continue; // no lasting id: cannot return
    seen.set(r.bucketKey, (seen.get(r.bucketKey) ?? new Set()).add(day));
  }
  const cohorts = days.slice(0, cohortDays).map((day) => {
    const dayMs = Date.parse(day);
    let size = 0;
    let returned = 0;
    for (const visited of seen.values()) {
      const first = [...visited].sort()[0];
      if (first !== day) continue;
      size += 1;
      if ([...visited].some((d) => d > day && Date.parse(d) - dayMs <= within * 86_400_000)) returned += 1;
    }
    const complete = Date.parse(days[days.length - 1]!) - dayMs >= within * 86_400_000;
    return { day, newVisitors: size, returnedWithin: returned, rate: size ? Math.round((returned / size) * 1000) / 10 : null, complete };
  });
  return {
    returnWithinDays: within,
    note: "First seen = first day in this window, so visitors from before it can show up as new on the first days. Incomplete cohorts have not had the full return window yet.",
    cohorts,
  };
}

// ── Web vitals ───────────────────────────────────────────────────────────────

function p75(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.75) - 1)]!;
}

export async function getWebVitals(params: { days?: number; metric?: string; template?: string; device?: string }, store = getProductEventStore(), now = new Date()) {
  const days = lastDays(params.days ?? 7, now);
  const byDay = await loadDays(days, store);
  const groups = new Map<string, { metric: string; template: string; values: number[]; poorTargets: Record<string, number> }>();
  for (const rows of byDay.values()) {
    for (const r of rows) {
      if (r.eventName !== "web_vitals") continue;
      const metric = str(r.params.name);
      const value = num(r.params.value);
      const template = str(r.params.template) ?? "(none)";
      if (!metric || value === undefined) continue;
      if (params.metric && metric !== params.metric) continue;
      if (params.template && template !== params.template) continue;
      if (params.device && r.deviceFormFactor !== params.device) continue;
      const key = `${metric}|${template}`;
      const g = groups.get(key) ?? { metric, template, values: [], poorTargets: {} };
      g.values.push(value);
      if (r.params.rating === "poor") bump(g.poorTargets, str(r.params.lcp_target) ?? str(r.params.inp_target) ?? str(r.params.cls_target));
      groups.set(key, g);
    }
  }
  const rows = [...groups.values()].map((g) => {
    const [good, ni] = VITAL_THRESHOLDS[g.metric] ?? [Infinity, Infinity];
    const p = p75(g.values);
    const pct = (n: number) => Math.round((n / g.values.length) * 1000) / 10;
    return {
      metric: g.metric,
      template: g.template,
      samples: g.values.length,
      p75: p === null ? null : g.metric === "CLS" ? Math.round(p * 1000) / 1000 : Math.round(p),
      rating: p === null ? null : p <= good ? "good" : p <= ni ? "needs-improvement" : "poor",
      goodPct: pct(g.values.filter((v) => v <= good).length),
      poorPct: pct(g.values.filter((v) => v > ni).length),
      poorElements: top(g.poorTargets, 3),
    };
  });
  rows.sort((a, b) => (a.metric === b.metric ? b.samples - a.samples : a.metric < b.metric ? -1 : 1));
  return { days: days.length, thresholds: VITAL_THRESHOLDS, rows };
}

// ── Frustration (utils/replay/frustration-detector.ts) ───────────────────────

/** Rage, dead and error clicks as hotspots: one row per page kind, signal kind and element. */
export async function getFrustrationSignals(params: { days?: number; template?: string; limit?: number }, store = getProductEventStore(), now = new Date()) {
  const days = lastDays(params.days ?? 7, now);
  const byDay = await loadDays(days, store);
  type Spot = { pageTemplate: string; kind: string; selector: string; label: string; signals: number; sessions: Set<string>; examplePath: string; lastDay: string; samples: Map<string, string> };
  const spots = new Map<string, Spot>();
  const daily = new Map<string, { day: string; kind: string; signals: number; sessions: Set<string> }>();
  for (const day of days) {
    for (const r of byDay.get(day) ?? []) {
      if (r.eventName !== "frustration") continue;
      const path = str(r.params.path) ?? "/";
      const pageTemplate = pageTemplateForPath(path);
      if (params.template && pageTemplate !== params.template) continue;
      const kind = str(r.params.kind) ?? "unknown";
      const selector = str(r.params.selector) ?? "";
      const label = str(r.params.label) ?? "";
      const session = r.sessionId ?? r.bucketKey;
      const key = [pageTemplate, kind, selector, label].join("\u0000");
      const spot = spots.get(key) ?? { pageTemplate, kind, selector, label, signals: 0, sessions: new Set(), examplePath: path, lastDay: day, samples: new Map() };
      spot.signals += 1;
      spot.sessions.add(session);
      spot.examplePath = path;
      spot.lastDay = day;
      if (r.sessionId) {
        // Newest last; re-adding moves a session to the end.
        spot.samples.delete(r.sessionId);
        spot.samples.set(r.sessionId, day);
      }
      spots.set(key, spot);
      const d = daily.get(`${day}|${kind}`) ?? { day, kind, signals: 0, sessions: new Set() };
      d.signals += 1;
      d.sessions.add(session);
      daily.set(`${day}|${kind}`, d);
    }
  }
  const limit = Math.max(1, Math.min(200, params.limit ?? 50));
  return {
    from: days[0]!,
    to: days[days.length - 1]!,
    hotspots: [...spots.values()]
      .sort((a, b) => b.sessions.size - a.sessions.size || b.signals - a.signals)
      .slice(0, limit)
      .map(({ sessions, samples, ...s }) => ({
        ...s,
        sessions: sessions.size,
        sampleSessions: [...samples].slice(-5).reverse().map(([sessionId, day]) => ({ sessionId, day })),
      })),
    daily: [...daily.values()].map((d) => ({ ...d, sessions: d.sessions.size })),
    caveats: [
      "A rage click is 3 or more clicks within 0.7 s in one spot; a dead click is a click on something clickable after which nothing changed for 1 s; an error click is a click followed by an error within 1 s. Collected since the release of 2026-12-30, only from visitors who allowed statistics.",
    ],
  };
}

/** The product events of some visits, for the recording narratives (server/replay/replays.ts). */
export async function getSessionsEvents(sessionIds: string[], days: string[], store = getProductEventStore()) {
  const wanted = new Set(sessionIds);
  const byDay = await loadDays([...new Set(days)].sort(), store);
  type Entry = { context: Record<string, unknown> | null; events: Array<{ eventKey: string; at: string | null; pagePath: string | null; params: Record<string, unknown> }> };
  const sessions = new Map<string, Entry>();
  for (const rows of byDay.values()) {
    for (const r of rows) {
      // The recording has its own frustration markers.
      if (!r.sessionId || !wanted.has(r.sessionId) || r.eventName === "frustration") continue;
      const entry = sessions.get(r.sessionId) ?? { context: { country: r.countryCode, device: r.deviceFormFactor, platform: r.platform, browser: r.browser, signedIn: r.signedIn }, events: [] };
      entry.events.push({ eventKey: r.eventName, at: r.timestamp, pagePath: str(r.params.path) ?? null, params: r.params });
      sessions.set(r.sessionId, entry);
    }
  }
  return { sessions, caveats: [] as string[] };
}
