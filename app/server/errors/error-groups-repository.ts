/**
 * Storage for error tracking (spec 14, B3): ErrorGroups, ErrorEvents and ErrorGroupHistory in
 * DynamoDB, plus an in-memory twin for local dev (no OBSERVABILITY_PREFIX) and tests. Both implement ErrorStore.
 *
 * ErrorGroups is one item per group. Counters are flat attributes with a prefix so a single
 * UpdateItem can bump them atomically with ADD, no read-modify-write:
 *   d#yyyy-mm-dd      events that day (kept 90 days)
 *   s#yyyy-mm-dd      string set of hashed session ids that day, capped (SESSION_SET_CAP). The
 *                     count is the set size, so it is "at least" once the cap is reached. This is
 *                     the "small capped set" the spec allows instead of a HyperLogLog: exact below
 *                     the cap, atomic with ADD, and only one hashed id per consented session.
 *   h#yyyy-mm-ddThh   events that hour (kept 7 days; spike detection and the 24 hour digest)
 *   b#<browser>, t#<template>, r#<release>   all-time counts per browser, page template, release
 * Stale d#/s#/h# attributes are removed by a second UpdateItem the first time an event arrives
 * after they age out. An item stays far below DynamoDB's 400 KB cap (about 60 KB at 90 busy days).
 *
 * The GSI StatusLastSeenIndex (status + lastSeen) drives the list view. Merged-away groups keep
 * their item with `mergedInto` set and are skipped by the list.
 *
 * ErrorGroupHistory also holds one item per release under the pseudo group id RELEASES_PK (sk
 * `release#<sha>`): first and last seen, events and new groups, which is what the Releases view,
 * `get_release_health` and "last report received" read. It saves a fourth table.
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import type {
  ErrorEventRecord,
  ErrorGroup,
  ErrorGroupStatus,
  ErrorHistoryEntry,
  ReleaseRecord,
} from "./types";
import { getDynamoDbDocumentClient } from "./dynamodb-client";
import {
  ERROR_RETENTION_DAYS,
  GROUPS_STATUS_INDEX,
  errorTableNames,
  errorTrackingPrefix,
} from "./error-tracking-config";

export const RELEASES_PK = "_releases";
const HOURLY_RETENTION_HOURS = 24 * 7 + 2;

// ---------------------------------------------------------------------------
// Keys and item <-> group
// ---------------------------------------------------------------------------

export const dayKey = (d: Date): string => d.toISOString().slice(0, 10);
export const hourKey = (d: Date): string => d.toISOString().slice(0, 13);

type Item = Record<string, unknown>;

function num(v: unknown): number {
  return typeof v === "number" ? v : 0;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

export function groupFromItem(item: Item): ErrorGroup {
  const group: ErrorGroup = {
    groupId: String(item.groupId),
    status: (str(item.status) as ErrorGroupStatus) ?? "unresolved",
    title: str(item.title) ?? "(untitled)",
    name: str(item.name) ?? "Error",
    culprit: str(item.culprit) ?? "",
    level: str(item.level) ?? "error",
    firstSeen: str(item.firstSeen) ?? "",
    lastSeen: str(item.lastSeen) ?? "",
    count: num(item.count),
    firstRelease: str(item.firstRelease),
    lastRelease: str(item.lastRelease),
    resolvedInRelease: str(item.resolvedInRelease),
    resolvedAt: str(item.resolvedAt),
    ignoredUntilCount: typeof item.ignoredUntilCount === "number" ? item.ignoredUntilCount : undefined,
    assignee: str(item.assignee),
    mergedInto: str(item.mergedInto),
    mergedFrom: item.mergedFrom instanceof Set ? [...(item.mergedFrom as Set<string>)] : Array.isArray(item.mergedFrom) ? (item.mergedFrom as string[]) : [],
    lastRegressedRelease: str(item.lastRegressedRelease),
    lastRegressedAt: str(item.lastRegressedAt),
    daily: {},
    sessionsDaily: {},
    hourly: {},
    browsers: {},
    templates: {},
    releases: {},
  };
  for (const [key, value] of Object.entries(item)) {
    if (key.startsWith("d#")) group.daily[key.slice(2)] = num(value);
    else if (key.startsWith("s#")) group.sessionsDaily[key.slice(2)] = value instanceof Set ? value.size : Array.isArray(value) ? value.length : 0;
    else if (key.startsWith("h#")) group.hourly[key.slice(2)] = num(value);
    else if (key.startsWith("b#")) group.browsers[key.slice(2)] = num(value);
    else if (key.startsWith("t#")) group.templates[key.slice(2)] = num(value);
    else if (key.startsWith("r#")) group.releases[key.slice(2)] = num(value);
  }
  return group;
}

/** Attribute names of counters that have aged out and should be removed. */
export function staleCounterKeys(item: Item, now: Date): string[] {
  const dayCutoff = dayKey(new Date(now.getTime() - ERROR_RETENTION_DAYS * 86_400_000));
  const hourCutoff = hourKey(new Date(now.getTime() - HOURLY_RETENTION_HOURS * 3_600_000));
  const stale: string[] = [];
  for (const key of Object.keys(item)) {
    if ((key.startsWith("d#") || key.startsWith("s#")) && key.slice(2) < dayCutoff) stale.push(key);
    else if (key.startsWith("h#") && key.slice(2) < hourCutoff) stale.push(key);
  }
  return stale;
}

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

export interface RecordEventInput {
  groupId: string;
  now: Date;
  title: string;
  name: string;
  culprit: string;
  level: string;
  release?: string;
  browser?: string;
  template?: string;
  /** Hash of the consented session id; added to the day's capped set when given. */
  sessionHash?: string;
}

export interface RecordEventResult {
  group: ErrorGroup;
  isNew: boolean;
  /** Events counted for this group today, including this one (drives the per-day sample cap). */
  dayCount: number;
}

export interface GroupPatch {
  set?: Record<string, string | number | boolean | Set<string>>;
  remove?: string[];
  /** Adds to string-set attributes (mergedFrom). */
  addToSets?: Record<string, string[]>;
}

export interface ErrorStore {
  getGroup(groupId: string): Promise<ErrorGroup | null>;
  recordEvent(input: RecordEventInput): Promise<RecordEventResult>;
  /** Resolved -> unresolved. False when another writer already did it (or it was not resolved). */
  reopenResolved(groupId: string, release: string | undefined, now: Date): Promise<boolean>;
  /** Ignored -> unresolved, for "ignore until N more events". */
  reopenIgnored(groupId: string): Promise<boolean>;
  patchGroup(groupId: string, patch: GroupPatch): Promise<ErrorGroup | null>;
  /** Adds another group's counters into this one (merge). Sessions are not merged. */
  addCounters(groupId: string, counters: { count: number; daily: Record<string, number>; hourly: Record<string, number>; browsers: Record<string, number>; templates: Record<string, number>; releases: Record<string, number> }): Promise<void>;
  /** True when this call set the marker, false when it was already set to that value. Dedupes alerts. */
  claimAlert(groupId: string, key: string, value: string): Promise<boolean>;
  listGroupsByStatus(status: ErrorGroupStatus, opts: { sinceLastSeen?: string; limit: number }): Promise<ErrorGroup[]>;
  putEvent(event: ErrorEventRecord): Promise<void>;
  listEvents(groupId: string, opts: { limit: number }): Promise<ErrorEventRecord[]>;
  appendHistory(entry: ErrorHistoryEntry): Promise<void>;
  listHistory(groupId: string, limit: number): Promise<ErrorHistoryEntry[]>;
  touchRelease(release: string, now: Date, newGroup: boolean): Promise<void>;
  listReleases(): Promise<ReleaseRecord[]>;
}

const historySk = (ts: string): string => `${ts}#${randomUUID().slice(0, 6)}`;

// ---------------------------------------------------------------------------
// DynamoDB implementation
// ---------------------------------------------------------------------------

function isConditionFailure(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === "ConditionalCheckFailedException";
}

/** Builds placeholder names/values so counter attributes like `d#2026-10-21` are legal in expressions. */
class ExpressionBuilder {
  names: Record<string, string> = {};
  values: Record<string, unknown> = {};
  private nameOf = new Map<string, string>();
  private n = 0;
  name(attr: string): string {
    let ref = this.nameOf.get(attr);
    if (!ref) {
      ref = `#n${this.n++}`;
      this.nameOf.set(attr, ref);
      this.names[ref] = attr;
    }
    return ref;
  }
  value(v: unknown): string {
    const ref = `:v${Object.keys(this.values).length}`;
    this.values[ref] = v;
    return ref;
  }
}

export function createDynamoErrorStore(prefix: string): ErrorStore {
  const tables = errorTableNames(prefix);
  const doc = getDynamoDbDocumentClient;

  async function getItem(groupId: string): Promise<Item | null> {
    const res = await doc().send(new GetCommand({ TableName: tables.groups, Key: { groupId } }));
    return (res.Item as Item | undefined) ?? null;
  }

  async function pruneStale(item: Item, now: Date): Promise<void> {
    const stale = staleCounterKeys(item, now);
    if (stale.length === 0) return;
    const b = new ExpressionBuilder();
    await doc().send(
      new UpdateCommand({
        TableName: tables.groups,
        Key: { groupId: item.groupId as string },
        UpdateExpression: `REMOVE ${stale.map((k) => b.name(k)).join(", ")}`,
        ExpressionAttributeNames: b.names,
      }),
    );
  }

  return {
    async getGroup(groupId) {
      const item = await getItem(groupId);
      return item ? groupFromItem(item) : null;
    },

    async recordEvent(input) {
      const iso = input.now.toISOString();
      const b = new ExpressionBuilder();
      const sets: string[] = [];
      const adds: string[] = [];
      const setIfMissing = (attr: string, value: unknown) => sets.push(`${b.name(attr)} = if_not_exists(${b.name(attr)}, ${b.value(value)})`);
      setIfMissing("title", input.title);
      setIfMissing("name", input.name);
      setIfMissing("culprit", input.culprit);
      setIfMissing("level", input.level);
      setIfMissing("status", "unresolved");
      setIfMissing("firstSeen", iso);
      sets.push(`${b.name("lastSeen")} = ${b.value(iso)}`);
      if (input.release) {
        setIfMissing("firstRelease", input.release);
        sets.push(`${b.name("lastRelease")} = ${b.value(input.release)}`);
      }
      const day = dayKey(input.now);
      adds.push(`${b.name("count")} ${b.value(1)}`);
      adds.push(`${b.name(`d#${day}`)} ${b.value(1)}`);
      adds.push(`${b.name(`h#${hourKey(input.now)}`)} ${b.value(1)}`);
      if (input.browser) adds.push(`${b.name(`b#${input.browser}`)} ${b.value(1)}`);
      if (input.template) adds.push(`${b.name(`t#${input.template}`)} ${b.value(1)}`);
      if (input.release) adds.push(`${b.name(`r#${input.release}`)} ${b.value(1)}`);
      if (input.sessionHash) adds.push(`${b.name(`s#${day}`)} ${b.value(new Set([input.sessionHash]))}`);
      const res = await doc().send(
        new UpdateCommand({
          TableName: tables.groups,
          Key: { groupId: input.groupId },
          UpdateExpression: `SET ${sets.join(", ")} ADD ${adds.join(", ")}`,
          ExpressionAttributeNames: b.names,
          ExpressionAttributeValues: b.values,
          ReturnValues: "ALL_NEW",
        }),
      );
      const item = res.Attributes as Item;
      await pruneStale(item, input.now).catch(() => {});
      const group = groupFromItem(item);
      return { group, isNew: group.count === 1, dayCount: group.daily[day] ?? 1 };
    },

    async reopenResolved(groupId, release, now) {
      const b = new ExpressionBuilder();
      const sets = [`${b.name("status")} = ${b.value("unresolved")}`, `${b.name("lastRegressedAt")} = ${b.value(now.toISOString())}`];
      if (release) sets.push(`${b.name("lastRegressedRelease")} = ${b.value(release)}`);
      try {
        await doc().send(
          new UpdateCommand({
            TableName: tables.groups,
            Key: { groupId },
            UpdateExpression: `SET ${sets.join(", ")}`,
            ConditionExpression: `${b.name("status")} = ${b.value("resolved")}`,
            ExpressionAttributeNames: b.names,
            ExpressionAttributeValues: b.values,
          }),
        );
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },

    async reopenIgnored(groupId) {
      const b = new ExpressionBuilder();
      try {
        await doc().send(
          new UpdateCommand({
            TableName: tables.groups,
            Key: { groupId },
            UpdateExpression: `SET ${b.name("status")} = ${b.value("unresolved")} REMOVE ${b.name("ignoredUntilCount")}`,
            ConditionExpression: `${b.name("status")} = ${b.value("ignored")}`,
            ExpressionAttributeNames: b.names,
            ExpressionAttributeValues: b.values,
          }),
        );
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },

    async patchGroup(groupId, patch) {
      const b = new ExpressionBuilder();
      const sets = Object.entries(patch.set ?? {}).map(([k, v]) => `${b.name(k)} = ${b.value(v)}`);
      const adds = Object.entries(patch.addToSets ?? {}).map(([k, v]) => `${b.name(k)} ${b.value(new Set(v))}`);
      const removes = (patch.remove ?? []).map((k) => b.name(k));
      const expr = [sets.length ? `SET ${sets.join(", ")}` : "", removes.length ? `REMOVE ${removes.join(", ")}` : "", adds.length ? `ADD ${adds.join(", ")}` : ""]
        .filter(Boolean)
        .join(" ");
      if (!expr) return this.getGroup(groupId);
      try {
        const res = await doc().send(
          new UpdateCommand({
            TableName: tables.groups,
            Key: { groupId },
            UpdateExpression: expr,
            ConditionExpression: "attribute_exists(groupId)",
            ExpressionAttributeNames: b.names,
            ...(Object.keys(b.values).length ? { ExpressionAttributeValues: b.values } : {}),
            ReturnValues: "ALL_NEW",
          }),
        );
        return groupFromItem(res.Attributes as Item);
      } catch (err) {
        if (isConditionFailure(err)) return null;
        throw err;
      }
    },

    async addCounters(groupId, counters) {
      const b = new ExpressionBuilder();
      const adds = [`${b.name("count")} ${b.value(counters.count)}`];
      for (const [k, v] of Object.entries(counters.daily)) adds.push(`${b.name(`d#${k}`)} ${b.value(v)}`);
      for (const [k, v] of Object.entries(counters.hourly)) adds.push(`${b.name(`h#${k}`)} ${b.value(v)}`);
      for (const [k, v] of Object.entries(counters.browsers)) adds.push(`${b.name(`b#${k}`)} ${b.value(v)}`);
      for (const [k, v] of Object.entries(counters.templates)) adds.push(`${b.name(`t#${k}`)} ${b.value(v)}`);
      for (const [k, v] of Object.entries(counters.releases)) adds.push(`${b.name(`r#${k}`)} ${b.value(v)}`);
      await doc().send(
        new UpdateCommand({
          TableName: tables.groups,
          Key: { groupId },
          UpdateExpression: `ADD ${adds.join(", ")}`,
          ConditionExpression: "attribute_exists(groupId)",
          ExpressionAttributeNames: b.names,
          ExpressionAttributeValues: b.values,
        }),
      );
    },

    async claimAlert(groupId, key, value) {
      const b = new ExpressionBuilder();
      try {
        await doc().send(
          new UpdateCommand({
            TableName: tables.groups,
            Key: { groupId },
            UpdateExpression: `SET ${b.name(key)} = ${b.value(value)}`,
            ConditionExpression: `attribute_exists(groupId) AND (attribute_not_exists(${b.name(key)}) OR ${b.name(key)} <> ${b.value(value)})`,
            ExpressionAttributeNames: b.names,
            ExpressionAttributeValues: b.values,
          }),
        );
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },

    async listGroupsByStatus(status, opts) {
      const groups: ErrorGroup[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const res = await doc().send(
          new QueryCommand({
            TableName: tables.groups,
            IndexName: GROUPS_STATUS_INDEX,
            KeyConditionExpression: opts.sinceLastSeen ? "#s = :s AND lastSeen >= :since" : "#s = :s",
            ExpressionAttributeNames: { "#s": "status" },
            ExpressionAttributeValues: { ":s": status, ...(opts.sinceLastSeen ? { ":since": opts.sinceLastSeen } : {}) },
            ScanIndexForward: false,
            ExclusiveStartKey: startKey,
          }),
        );
        for (const item of res.Items ?? []) groups.push(groupFromItem(item as Item));
        startKey = res.LastEvaluatedKey;
      } while (startKey && groups.length < opts.limit);
      return groups.slice(0, opts.limit);
    },

    async putEvent(event) {
      await doc().send(new PutCommand({ TableName: tables.events, Item: event }));
    },

    async listEvents(groupId, opts) {
      const res = await doc().send(
        new QueryCommand({
          TableName: tables.events,
          KeyConditionExpression: "groupId = :g",
          ExpressionAttributeValues: { ":g": groupId },
          ScanIndexForward: false,
          Limit: opts.limit,
        }),
      );
      return (res.Items ?? []) as ErrorEventRecord[];
    },

    async appendHistory(entry) {
      await doc().send(new PutCommand({ TableName: tables.history, Item: { ...entry, sk: historySk(entry.ts) } }));
    },

    async listHistory(groupId, limit) {
      const res = await doc().send(
        new QueryCommand({
          TableName: tables.history,
          KeyConditionExpression: "groupId = :g",
          ExpressionAttributeValues: { ":g": groupId },
          ScanIndexForward: false,
          Limit: limit,
        }),
      );
      return (res.Items ?? []).map((i) => {
        const { sk: _sk, ...rest } = i as Item;
        return rest as unknown as ErrorHistoryEntry;
      });
    },

    async touchRelease(release, now, newGroup) {
      const b = new ExpressionBuilder();
      const iso = now.toISOString();
      await doc().send(
        new UpdateCommand({
          TableName: tables.history,
          Key: { groupId: RELEASES_PK, sk: `release#${release}` },
          UpdateExpression: `SET ${b.name("release")} = ${b.value(release)}, ${b.name("firstSeen")} = if_not_exists(${b.name("firstSeen")}, ${b.value(iso)}), ${b.name("lastSeen")} = ${b.value(iso)} ADD ${b.name("events")} ${b.value(1)}, ${b.name("newGroups")} ${b.value(newGroup ? 1 : 0)}`,
          ExpressionAttributeNames: b.names,
          ExpressionAttributeValues: b.values,
        }),
      );
    },

    async listReleases() {
      const res = await doc().send(
        new QueryCommand({
          TableName: tables.history,
          KeyConditionExpression: "groupId = :g",
          ExpressionAttributeValues: { ":g": RELEASES_PK },
        }),
      );
      return (res.Items ?? []).map((i) => ({
        release: String(i.release),
        firstSeen: String(i.firstSeen),
        lastSeen: String(i.lastSeen),
        events: num(i.events),
        newGroups: num(i.newGroups),
      }));
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory implementation (local dev and tests)
// ---------------------------------------------------------------------------

export function createMemoryErrorStore(): ErrorStore & { _items: Map<string, Item> } {
  const items = new Map<string, Item>();
  const events: ErrorEventRecord[] = [];
  const history: ErrorHistoryEntry[] = [];
  const releases = new Map<string, ReleaseRecord>();

  const addNum = (item: Item, key: string, n: number) => {
    item[key] = num(item[key]) + n;
  };

  const store: ErrorStore & { _items: Map<string, Item> } = {
    _items: items,
    async getGroup(groupId) {
      const item = items.get(groupId);
      return item ? groupFromItem(item) : null;
    },
    async recordEvent(input) {
      const iso = input.now.toISOString();
      let item = items.get(input.groupId);
      if (!item) {
        item = { groupId: input.groupId, title: input.title, name: input.name, culprit: input.culprit, level: input.level, status: "unresolved", firstSeen: iso };
        items.set(input.groupId, item);
      }
      item.lastSeen = iso;
      if (input.release) {
        item.firstRelease ??= input.release;
        item.lastRelease = input.release;
      }
      const day = dayKey(input.now);
      addNum(item, "count", 1);
      addNum(item, `d#${day}`, 1);
      addNum(item, `h#${hourKey(input.now)}`, 1);
      if (input.browser) addNum(item, `b#${input.browser}`, 1);
      if (input.template) addNum(item, `t#${input.template}`, 1);
      if (input.release) addNum(item, `r#${input.release}`, 1);
      if (input.sessionHash) {
        const set = (item[`s#${day}`] as Set<string> | undefined) ?? new Set<string>();
        set.add(input.sessionHash);
        item[`s#${day}`] = set;
      }
      for (const key of staleCounterKeys(item, input.now)) delete item[key];
      const group = groupFromItem(item);
      return { group, isNew: group.count === 1, dayCount: group.daily[day] ?? 1 };
    },
    async reopenResolved(groupId, release, now) {
      const item = items.get(groupId);
      if (!item || item.status !== "resolved") return false;
      item.status = "unresolved";
      item.lastRegressedAt = now.toISOString();
      if (release) item.lastRegressedRelease = release;
      return true;
    },
    async reopenIgnored(groupId) {
      const item = items.get(groupId);
      if (!item || item.status !== "ignored") return false;
      item.status = "unresolved";
      delete item.ignoredUntilCount;
      return true;
    },
    async patchGroup(groupId, patch) {
      const item = items.get(groupId);
      if (!item) return null;
      Object.assign(item, patch.set ?? {});
      for (const k of patch.remove ?? []) delete item[k];
      for (const [k, v] of Object.entries(patch.addToSets ?? {})) item[k] = new Set([...((item[k] as Set<string> | undefined) ?? []), ...v]);
      return groupFromItem(item);
    },
    async addCounters(groupId, counters) {
      const item = items.get(groupId);
      if (!item) return;
      addNum(item, "count", counters.count);
      for (const [k, v] of Object.entries(counters.daily)) addNum(item, `d#${k}`, v);
      for (const [k, v] of Object.entries(counters.hourly)) addNum(item, `h#${k}`, v);
      for (const [k, v] of Object.entries(counters.browsers)) addNum(item, `b#${k}`, v);
      for (const [k, v] of Object.entries(counters.templates)) addNum(item, `t#${k}`, v);
      for (const [k, v] of Object.entries(counters.releases)) addNum(item, `r#${k}`, v);
    },
    async claimAlert(groupId, key, value) {
      const item = items.get(groupId);
      if (!item || item[key] === value) return false;
      item[key] = value;
      return true;
    },
    async listGroupsByStatus(status, opts) {
      return [...items.values()]
        .filter((i) => i.status === status && (!opts.sinceLastSeen || String(i.lastSeen) >= opts.sinceLastSeen))
        .sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)))
        .slice(0, opts.limit)
        .map(groupFromItem);
    },
    async putEvent(event) {
      events.push(event);
    },
    async listEvents(groupId, opts) {
      return events
        .filter((e) => e.groupId === groupId)
        .sort((a, b) => b.sk.localeCompare(a.sk))
        .slice(0, opts.limit);
    },
    async appendHistory(entry) {
      history.push(entry);
    },
    async listHistory(groupId, limit) {
      return history
        .filter((h) => h.groupId === groupId)
        .sort((a, b) => b.ts.localeCompare(a.ts))
        .slice(0, limit);
    },
    async touchRelease(release, now, newGroup) {
      const iso = now.toISOString();
      const rec = releases.get(release) ?? { release, firstSeen: iso, lastSeen: iso, events: 0, newGroups: 0 };
      rec.lastSeen = iso;
      rec.events += 1;
      rec.newGroups += newGroup ? 1 : 0;
      releases.set(release, rec);
    },
    async listReleases() {
      return [...releases.values()];
    },
  };
  return store;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

let override: ErrorStore | null = null;
let cached: { prefix: string | null; store: ErrorStore } | null = null;

/** DynamoDB when OBSERVABILITY_PREFIX is set, otherwise one in-memory store per process. */
export function getErrorStore(): ErrorStore {
  if (override) return override;
  const prefix = errorTrackingPrefix();
  if (!cached || cached.prefix !== prefix) {
    cached = { prefix, store: prefix ? createDynamoErrorStore(prefix) : createMemoryErrorStore() };
  }
  return cached.store;
}

export function setErrorStoreForTests(store: ErrorStore | null): void {
  override = store;
  cached = null;
}
