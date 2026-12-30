/**
 * The read/write service behind /backoffice/errors (server/routes/backoffice-errors.ts) and the
 * error MCP tools (server/mcp/errors-mcp-tools.ts), so the page and the tools cannot disagree
 * (spec 14, Part C). All of it runs on the ErrorStore: DynamoDB in AWS, memory in local dev.
 *
 * Counting notes that the UI and the tool descriptions repeat:
 *   - "events" are processed reports, all of them, consented or not.
 *   - "sessions" are distinct consented sessions per day, summed over the period (a session seen on
 *     two days counts twice) and capped per day (SESSION_SET_CAP); treat it as "at least".
 *   - The 14 day spark and the 90 day series come from per-day counters; the 7 day hourly counters
 *     feed spike detection and the daily digest.
 */
import type { ErrorActor, ErrorEventRecord, ErrorGroup, ErrorGroupStatus, ErrorHistoryEntry, ReleaseRecord } from "./types";
import { dayKey, getErrorStore, hourKey, type ErrorStore } from "./error-groups-repository";
import { ERROR_RETENTION_DAYS, errorTrackingPrefix } from "./error-tracking-config";

export const MAX_LIST_GROUPS = 200;
export const MAX_PERIOD_DAYS = 90;
export const MAX_BULK_GROUPS = 100;
const CANDIDATE_LIMIT = 500;
const SPARK_DAYS = 14;

export type ErrorSort = "events" | "sessions" | "first_seen" | "last_seen";

export interface ListErrorGroupsParams {
  status?: ErrorGroupStatus | "all";
  periodDays?: number;
  release?: string;
  template?: string;
  browser?: string;
  query?: string;
  sort?: ErrorSort;
  limit?: number;
}

export interface ErrorGroupRow {
  groupId: string;
  status: ErrorGroupStatus;
  title: string;
  culprit: string;
  level: string;
  firstSeen: string;
  lastSeen: string;
  /** Events in the period. */
  events: number;
  /** Session-days in the period, see the file header. */
  sessions: number;
  totalEvents: number;
  firstRelease?: string;
  lastRelease?: string;
  resolvedInRelease?: string;
  assignee?: string;
  /** Events per day for the last 14 days, oldest first. */
  spark: number[];
}

export function clampPeriod(days: number | undefined, fallback = 30): number {
  const n = Number.isFinite(days) ? Math.floor(days as number) : fallback;
  return Math.min(MAX_PERIOD_DAYS, Math.max(1, n));
}

export function lastDays(now: Date, days: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) out.push(dayKey(new Date(now.getTime() - i * 86_400_000)));
  return out;
}

const sum = (rec: Record<string, number>, keys: string[]) => keys.reduce((n, k) => n + (rec[k] ?? 0), 0);

export function toRow(group: ErrorGroup, days: string[], sparkDays: string[]): ErrorGroupRow {
  return {
    groupId: group.groupId,
    status: group.status,
    title: group.title,
    culprit: group.culprit,
    level: group.level,
    firstSeen: group.firstSeen,
    lastSeen: group.lastSeen,
    events: sum(group.daily, days),
    sessions: sum(group.sessionsDaily, days),
    totalEvents: group.count,
    firstRelease: group.firstRelease,
    lastRelease: group.lastRelease,
    resolvedInRelease: group.resolvedInRelease,
    assignee: group.assignee,
    spark: sparkDays.map((d) => group.daily[d] ?? 0),
  };
}

async function candidateGroups(store: ErrorStore, status: ErrorGroupStatus | "all" | undefined, sinceIso: string): Promise<ErrorGroup[]> {
  const statuses: ErrorGroupStatus[] = !status || status === "all" ? ["unresolved", "resolved", "ignored"] : [status];
  const lists = await Promise.all(statuses.map((s) => store.listGroupsByStatus(s, { sinceLastSeen: sinceIso, limit: CANDIDATE_LIMIT })));
  return lists.flat().filter((g) => !g.mergedInto);
}

export async function listErrorGroups(
  params: ListErrorGroupsParams = {},
  store: ErrorStore = getErrorStore(),
  now: Date = new Date(),
): Promise<{ periodDays: number; total: number; groups: ErrorGroupRow[] }> {
  const periodDays = clampPeriod(params.periodDays, 30);
  const days = lastDays(now, periodDays);
  const sparkDays = lastDays(now, SPARK_DAYS);
  const status = params.status ?? "unresolved";
  const query = params.query?.trim().toLowerCase();
  const candidates = await candidateGroups(store, status, `${days[0]}T00:00:00.000Z`);
  const rows = candidates
    .filter((g) => (!params.release || (g.releases[params.release] ?? 0) > 0) && (!params.template || (g.templates[params.template] ?? 0) > 0) && (!params.browser || (g.browsers[params.browser] ?? 0) > 0))
    .filter((g) => !query || g.title.toLowerCase().includes(query) || g.culprit.toLowerCase().includes(query))
    .map((g) => toRow(g, days, sparkDays))
    .filter((r) => r.events > 0);
  const sort = params.sort ?? "events";
  const by: Record<ErrorSort, (a: ErrorGroupRow, b: ErrorGroupRow) => number> = {
    events: (a, b) => b.events - a.events || b.lastSeen.localeCompare(a.lastSeen),
    sessions: (a, b) => b.sessions - a.sessions || b.events - a.events,
    first_seen: (a, b) => b.firstSeen.localeCompare(a.firstSeen),
    last_seen: (a, b) => b.lastSeen.localeCompare(a.lastSeen),
  };
  rows.sort(by[sort]);
  const limit = Math.min(MAX_LIST_GROUPS, Math.max(1, params.limit ?? 50));
  return { periodDays, total: rows.length, groups: rows.slice(0, limit) };
}

// ---------------------------------------------------------------------------
// One group
// ---------------------------------------------------------------------------

export interface ErrorGroupDetail {
  group: Omit<ErrorGroup, "daily" | "sessionsDaily" | "hourly" | "browsers" | "templates" | "releases">;
  /** Last 90 days, oldest first. */
  daily: { day: string; events: number; sessions: number }[];
  releases: { release: string; events: number }[];
  browsers: { browser: string; events: number }[];
  templates: { template: string; events: number }[];
  samples: ErrorEventRecord[];
  history: ErrorHistoryEntry[];
}

const topN = (rec: Record<string, number>, n: number) =>
  Object.entries(rec)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);

export async function getErrorGroupDetail(
  groupId: string,
  opts: { samples?: number; redactActors?: boolean } = {},
  store: ErrorStore = getErrorStore(),
  now: Date = new Date(),
): Promise<ErrorGroupDetail | null> {
  const found = await store.getGroup(groupId);
  if (!found) return null;
  const { daily, sessionsDaily, hourly: _hourly, browsers, templates, releases, ...rest } = found;
  const sampleCount = Math.min(20, Math.max(0, opts.samples ?? 3));
  const sources = [groupId, ...found.mergedFrom];
  const sampleLists = sampleCount > 0 ? await Promise.all(sources.map((id) => store.listEvents(id, { limit: sampleCount }))) : [];
  const samples = sampleLists
    .flat()
    .sort((a, b) => b.sk.localeCompare(a.sk))
    .slice(0, sampleCount);
  const history = await store.listHistory(groupId, 100);
  return {
    group: rest,
    daily: lastDays(now, ERROR_RETENTION_DAYS).map((day) => ({ day, events: daily[day] ?? 0, sessions: sessionsDaily[day] ?? 0 })),
    releases: topN(releases, 20).map(([release, events]) => ({ release, events })),
    browsers: topN(browsers, 10).map(([browser, events]) => ({ browser, events })),
    templates: topN(templates, 10).map(([template, events]) => ({ template, events })),
    samples,
    history: opts.redactActors ? history.map(redactHistoryActor) : history,
  };
}

/** For MCP output: who acted is "backoffice", "mcp" or "system", never a name or an address. */
export function redactHistoryActor(entry: ErrorHistoryEntry): ErrorHistoryEntry {
  return { ...entry, actor: entry.source };
}

/** An assignee as a short label (the part of the address before the @), for MCP output. */
export function assigneeLabel(assignee: string | undefined): string | undefined {
  return assignee ? assignee.split("@")[0] : undefined;
}

// ---------------------------------------------------------------------------
// Trends and releases
// ---------------------------------------------------------------------------

export interface TrendParams {
  periodDays?: number;
  granularity?: "day" | "week";
  groupId?: string;
  splitBy?: "release" | "template" | "browser";
}

function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const offset = (d.getUTCDay() + 6) % 7;
  return dayKey(new Date(d.getTime() - offset * 86_400_000));
}

export async function getErrorTrends(params: TrendParams = {}, store: ErrorStore = getErrorStore(), now: Date = new Date()) {
  const periodDays = clampPeriod(params.periodDays, 30);
  const days = lastDays(now, periodDays);
  const groups = params.groupId
    ? [await store.getGroup(params.groupId)].filter((g): g is ErrorGroup => g !== null)
    : await candidateGroups(store, "all", `${days[0]}T00:00:00.000Z`);
  const buckets = new Map<string, { events: number; sessions: number }>();
  for (const day of days) buckets.set(params.granularity === "week" ? weekStart(day) : day, { events: 0, sessions: 0 });
  for (const g of groups) {
    for (const day of days) {
      const bucket = buckets.get(params.granularity === "week" ? weekStart(day) : day)!;
      bucket.events += g.daily[day] ?? 0;
      bucket.sessions += g.sessionsDaily[day] ?? 0;
    }
  }
  const field = params.splitBy === "release" ? "releases" : params.splitBy === "template" ? "templates" : params.splitBy === "browser" ? "browsers" : null;
  const totals: Record<string, number> = {};
  if (field) for (const g of groups) for (const [k, v] of Object.entries(g[field])) totals[k] = (totals[k] ?? 0) + v;
  return {
    from: days[0],
    to: days[days.length - 1],
    granularity: params.granularity ?? "day",
    groupsIncluded: groups.length,
    series: [...buckets.entries()].map(([bucket, v]) => ({ bucket, ...v })),
    ...(field
      ? {
          splitBy: params.splitBy,
          // Per-key counters are all-time per group, not per day, so the split is a distribution of
          // the included groups rather than a time series.
          breakdown: topN(totals, 15).map(([key, events]) => ({ key, events })),
          breakdownNote: "All-time counts of the included groups, not limited to the period.",
        }
      : {}),
  };
}

export async function listReleaseSummaries(store: ErrorStore = getErrorStore()): Promise<ReleaseRecord[]> {
  const releases = await store.listReleases();
  return releases.sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
}

export async function getReleaseHealth(
  params: { release?: string; compareTo?: string } = {},
  store: ErrorStore = getErrorStore(),
  now: Date = new Date(),
) {
  const releases = await listReleaseSummaries(store);
  const current = params.release ? releases.find((r) => r.release === params.release) : releases[0];
  if (!current) return null;
  const previous = params.compareTo ? releases.find((r) => r.release === params.compareTo) : releases[releases.findIndex((r) => r.release === current.release) + 1];
  const days = lastDays(now, MAX_PERIOD_DAYS);
  const groups = await candidateGroups(store, "all", `${days[0]}T00:00:00.000Z`);
  const row = (g: ErrorGroup) => toRow(g, days, lastDays(now, SPARK_DAYS));
  const summarise = (r: ReleaseRecord) => {
    const newGroups = groups.filter((g) => g.firstRelease === r.release);
    const regressed = groups.filter((g) => g.lastRegressedRelease === r.release);
    const hit = groups.filter((g) => (g.releases[r.release] ?? 0) > 0).sort((a, b) => (b.releases[r.release] ?? 0) - (a.releases[r.release] ?? 0));
    return {
      release: r.release,
      firstSeen: r.firstSeen,
      lastSeen: r.lastSeen,
      events: r.events,
      newGroupCount: newGroups.length,
      regressedGroupCount: regressed.length,
      newGroups: newGroups.map(row),
      regressedGroups: regressed.map(row),
      topGroups: hit.slice(0, 10).map((g) => ({ ...row(g), eventsInRelease: g.releases[r.release] ?? 0 })),
    };
  };
  return {
    current: summarise(current),
    previous: previous ? summarise(previous) : null,
    // The share of sessions that hit an error needs total sessions, which live in the analytics
    // tables; this pipeline only knows the sessions that had an error.
    errorRatePerSession: null as null,
    note: "Event and session counts come from error reports only. A per-session error rate needs the analytics session totals.",
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type ErrorGroupAction =
  | { type: "resolve"; release?: string; note?: string }
  | { type: "ignore"; untilEvents?: number; note?: string }
  | { type: "unresolve"; note?: string }
  | { type: "assign"; assignee: string | null; note?: string }
  | { type: "comment"; note: string }
  | { type: "merge"; targetGroupId: string; note?: string };

export class ErrorGroupActionError extends Error {}

export async function applyErrorGroupAction(
  groupId: string,
  action: ErrorGroupAction,
  actor: ErrorActor,
  store: ErrorStore = getErrorStore(),
  now: Date = new Date(),
): Promise<ErrorGroup> {
  const group = await store.getGroup(groupId);
  if (!group) throw new ErrorGroupActionError(`No error group ${groupId}`);
  const ts = now.toISOString();
  const entry = (type: ErrorHistoryEntry["type"], note?: string, data?: ErrorHistoryEntry["data"]): ErrorHistoryEntry => ({
    groupId,
    ts,
    type,
    actor: actor.actor,
    source: actor.source,
    ...(note ? { note: note.slice(0, 1000) } : {}),
    ...(data ? { data } : {}),
  });
  let updated: ErrorGroup | null = null;

  switch (action.type) {
    case "resolve": {
      const release = action.release ?? (await listReleaseSummaries(store))[0]?.release ?? group.lastRelease;
      updated = await store.patchGroup(groupId, {
        set: { status: "resolved", resolvedAt: ts, ...(release ? { resolvedInRelease: release } : {}) },
        remove: ["ignoredUntilCount", ...(release ? [] : ["resolvedInRelease"])],
      });
      await store.appendHistory(entry("resolved", action.note, { release: release ?? null }));
      break;
    }
    case "ignore": {
      const until = action.untilEvents && action.untilEvents > 0 ? group.count + Math.floor(action.untilEvents) : undefined;
      updated = await store.patchGroup(groupId, { set: { status: "ignored", ...(until ? { ignoredUntilCount: until } : {}) }, remove: until ? [] : ["ignoredUntilCount"] });
      await store.appendHistory(entry("ignored", action.note, { untilCount: until ?? null }));
      break;
    }
    case "unresolve": {
      updated = await store.patchGroup(groupId, { set: { status: "unresolved" }, remove: ["ignoredUntilCount"] });
      await store.appendHistory(entry("unresolved", action.note));
      break;
    }
    case "assign": {
      const assignee = action.assignee?.trim() || null;
      updated = await store.patchGroup(groupId, assignee ? { set: { assignee } } : { remove: ["assignee"] });
      await store.appendHistory(entry("assigned", action.note, { assignee }));
      break;
    }
    case "comment": {
      if (!action.note.trim()) throw new ErrorGroupActionError("A comment needs text");
      await store.appendHistory(entry("comment", action.note));
      updated = group;
      break;
    }
    case "merge": {
      if (action.targetGroupId === groupId) throw new ErrorGroupActionError("A group cannot be merged into itself");
      const target = await store.getGroup(action.targetGroupId);
      if (!target) throw new ErrorGroupActionError(`No error group ${action.targetGroupId}`);
      if (target.mergedInto) throw new ErrorGroupActionError("The target group was itself merged away; merge into its target instead");
      await store.addCounters(target.groupId, { count: group.count, daily: group.daily, hourly: group.hourly, browsers: group.browsers, templates: group.templates, releases: group.releases });
      await store.patchGroup(target.groupId, { addToSets: { mergedFrom: [groupId, ...group.mergedFrom] } });
      updated = await store.patchGroup(groupId, { set: { mergedInto: target.groupId, status: "ignored" } });
      await store.appendHistory(entry("merged", action.note, { into: target.groupId }));
      await store.appendHistory({ ...entry("merged", `Merged in ${groupId}`, { from: groupId }), groupId: target.groupId });
      break;
    }
  }
  if (!updated) throw new ErrorGroupActionError(`No error group ${groupId}`);
  return updated;
}

export async function applyBulkErrorAction(
  groupIds: string[],
  action: Extract<ErrorGroupAction, { type: "resolve" | "ignore" | "unresolve" }>,
  actor: ErrorActor,
  store: ErrorStore = getErrorStore(),
  now: Date = new Date(),
): Promise<{ updated: string[]; failed: { groupId: string; error: string }[] }> {
  const updated: string[] = [];
  const failed: { groupId: string; error: string }[] = [];
  for (const id of groupIds.slice(0, MAX_BULK_GROUPS)) {
    try {
      await applyErrorGroupAction(id, action, actor, store, now);
      updated.push(id);
    } catch (err) {
      failed.push({ groupId: id, error: (err as Error).message });
    }
  }
  return { updated, failed };
}

// ---------------------------------------------------------------------------
// Pipeline health and digest
// ---------------------------------------------------------------------------

export async function getPipelineHealth(store: ErrorStore = getErrorStore()) {
  const releases = await store.listReleases();
  const lastReceivedAt = releases.map((r) => r.lastSeen).sort().pop() ?? null;
  return {
    lastReceivedAt,
    releasesSeen: releases.length,
    storage: errorTrackingPrefix() ? "dynamodb" : "memory (local dev)",
  };
}

export interface DigestData {
  newGroups: ErrorGroupRow[];
  regressedGroups: ErrorGroupRow[];
  top: (ErrorGroupRow & { events24h: number })[];
}

/** New, regressed and the 10 busiest groups over the 24 hours before `now`. */
export async function buildErrorDigest(store: ErrorStore = getErrorStore(), now: Date = new Date()): Promise<DigestData> {
  const days = lastDays(now, 2);
  const sparkDays = lastDays(now, SPARK_DAYS);
  const since = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const groups = await candidateGroups(store, "all", since);
  const hours: string[] = [];
  for (let i = 0; i < 24; i += 1) hours.push(hourKey(new Date(now.getTime() - i * 3_600_000)));
  const row = (g: ErrorGroup) => toRow(g, days, sparkDays);
  return {
    newGroups: groups.filter((g) => g.firstSeen >= since).map(row),
    regressedGroups: groups.filter((g) => g.lastRegressedAt && g.lastRegressedAt >= since).map(row),
    top: groups
      .map((g) => ({ ...row(g), events24h: sum(g.hourly, hours) }))
      .filter((g) => g.events24h > 0)
      .sort((a, b) => b.events24h - a.events24h)
      .slice(0, 10),
  };
}
