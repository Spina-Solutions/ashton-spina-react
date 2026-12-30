import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryErrorStore, type ErrorStore } from "../../server/errors/error-groups-repository";
import { processErrorReport } from "../../server/errors/process-error-report";
import {
  applyBulkErrorAction,
  applyErrorGroupAction,
  buildErrorDigest,
  getErrorGroupDetail,
  getErrorTrends,
  getPipelineHealth,
  getReleaseHealth,
  listErrorGroups,
} from "../../server/errors/error-groups";
import { makeReport } from "./helpers";

const NOW = new Date("2026-10-21T12:00:00.000Z");
const ACTOR = { actor: "ashton.spina@jobcrawls.com", source: "backoffice" as const };
let store: ErrorStore;

const ingest = (over = {}, at = NOW) =>
  processErrorReport(makeReport(over), { store, now: () => at, publish: async () => {}, productionStage: false, symbolicate: async (frames) => ({ frames, symbolicated: false }) });

beforeEach(() => {
  store = createMemoryErrorStore();
});

describe("listErrorGroups", () => {
  beforeEach(async () => {
    for (let i = 0; i < 3; i += 1) await ingest({ message: "alpha broke", browser: "Chrome", pageTemplate: "job", release: "a".repeat(40) });
    await ingest({ message: "beta broke", browser: "Safari", pageTemplate: "srp", release: "b".repeat(40), sessionId: "11111111-2222-4333-8444-555555555555" });
    await ingest({ message: "old gamma", pageTemplate: "company" }, new Date("2026-08-01T00:00:00.000Z"));
  });

  it("lists unresolved groups with events in the period, busiest first", async () => {
    const { groups, total } = await listErrorGroups({ periodDays: 7 }, store, NOW);
    expect(total).toBe(2);
    expect(groups.map((g) => [g.title, g.events])).toEqual([
      ["TypeError: alpha broke", 3],
      ["TypeError: beta broke", 1],
    ]);
    expect(groups[0]!.spark).toHaveLength(14);
    expect(groups[0]!.spark[13]).toBe(3);
    expect(groups[1]!.sessions).toBe(1);
  });

  it("filters by release, template, browser and title text", async () => {
    expect((await listErrorGroups({ release: "b".repeat(40) }, store, NOW)).groups).toHaveLength(1);
    expect((await listErrorGroups({ template: "job" }, store, NOW)).groups[0]!.title).toContain("alpha");
    expect((await listErrorGroups({ browser: "Safari" }, store, NOW)).groups[0]!.title).toContain("beta");
    expect((await listErrorGroups({ query: "BETA" }, store, NOW)).groups).toHaveLength(1);
  });

  it("sorts by first seen and by sessions", async () => {
    expect((await listErrorGroups({ sort: "sessions" }, store, NOW)).groups[0]!.title).toContain("beta");
    expect((await listErrorGroups({ sort: "first_seen", periodDays: 90 }, store, NOW)).groups[0]!.title).not.toContain("old gamma");
  });

  it("respects status and clamps the period and limit", async () => {
    const { groups } = await listErrorGroups({ status: "resolved" }, store, NOW);
    expect(groups).toHaveLength(0);
    const wide = await listErrorGroups({ periodDays: 9999, limit: 1 }, store, NOW);
    expect(wide.periodDays).toBe(90);
    expect(wide.groups).toHaveLength(1);
    expect(wide.total).toBe(3);
  });
});

describe("getErrorGroupDetail", () => {
  it("returns daily counts, releases, samples and history; null for an unknown group", async () => {
    const r = await ingest({ release: "a".repeat(40) });
    await applyErrorGroupAction(r.groupId!, { type: "comment", note: "looking" }, ACTOR, store, NOW);
    const detail = (await getErrorGroupDetail(r.groupId!, { samples: 5 }, store, NOW))!;
    expect(detail.daily).toHaveLength(90);
    expect(detail.daily[89]).toEqual({ day: "2026-10-21", events: 1, sessions: 0 });
    expect(detail.releases).toEqual([{ release: "a".repeat(40), events: 1 }]);
    expect(detail.samples).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ type: "comment", actor: ACTOR.actor });
    expect(await getErrorGroupDetail("ffffffffffffffff", {}, store, NOW)).toBeNull();
  });

  it("redacts actors for agents", async () => {
    const r = await ingest();
    await applyErrorGroupAction(r.groupId!, { type: "comment", note: "n" }, ACTOR, store, NOW);
    const detail = (await getErrorGroupDetail(r.groupId!, { redactActors: true }, store, NOW))!;
    expect(detail.history[0]!.actor).toBe("backoffice");
  });
});

describe("actions", () => {
  it("resolve records the release and history with the actor; unresolve reverses it", async () => {
    await ingest({ release: "a".repeat(40) });
    const id = (await listErrorGroups({}, store, NOW)).groups[0]!.groupId;
    const resolved = await applyErrorGroupAction(id, { type: "resolve", note: "fixed in #123" }, ACTOR, store, NOW);
    expect(resolved).toMatchObject({ status: "resolved", resolvedInRelease: "a".repeat(40) });
    const reopened = await applyErrorGroupAction(id, { type: "unresolve" }, ACTOR, store, NOW);
    expect(reopened.status).toBe("unresolved");
    const history = await store.listHistory(id, 10);
    expect(history.map((h) => h.type).sort()).toEqual(["resolved", "unresolved"]);
    expect(history.every((h) => h.actor === ACTOR.actor && h.source === "backoffice")).toBe(true);
  });

  it("ignore forever, ignore until N events, assign, clear assignee", async () => {
    const r = await ingest();
    expect((await applyErrorGroupAction(r.groupId!, { type: "ignore" }, ACTOR, store, NOW)).status).toBe("ignored");
    expect((await applyErrorGroupAction(r.groupId!, { type: "ignore", untilEvents: 5 }, ACTOR, store, NOW)).ignoredUntilCount).toBe(6);
    expect((await applyErrorGroupAction(r.groupId!, { type: "assign", assignee: "john@jobcrawls.com" }, ACTOR, store, NOW)).assignee).toBe("john@jobcrawls.com");
    expect((await applyErrorGroupAction(r.groupId!, { type: "assign", assignee: null }, ACTOR, store, NOW)).assignee).toBeUndefined();
    expect((await applyErrorGroupAction(r.groupId!, { type: "unresolve" }, ACTOR, store, NOW)).ignoredUntilCount).toBeUndefined();
  });

  it("rejects an empty comment, an unknown group and a self-merge", async () => {
    const r = await ingest();
    await expect(applyErrorGroupAction(r.groupId!, { type: "comment", note: "  " }, ACTOR, store, NOW)).rejects.toThrow(/needs text/);
    await expect(applyErrorGroupAction("ffffffffffffffff", { type: "unresolve" }, ACTOR, store, NOW)).rejects.toThrow(/No error group/);
    await expect(applyErrorGroupAction(r.groupId!, { type: "merge", targetGroupId: r.groupId! }, ACTOR, store, NOW)).rejects.toThrow(/itself/);
  });

  it("merge moves counts to the target, hides the source and lists its samples under the target", async () => {
    const a = await ingest({ message: "alpha" });
    await ingest({ message: "alpha" });
    const b = await ingest({ message: "beta" });
    await applyErrorGroupAction(a.groupId!, { type: "merge", targetGroupId: b.groupId! }, ACTOR, store, NOW);
    const { groups } = await listErrorGroups({ status: "all" }, store, NOW);
    expect(groups.map((g) => [g.groupId, g.events])).toEqual([[b.groupId, 3]]);
    const detail = (await getErrorGroupDetail(b.groupId!, { samples: 10 }, store, NOW))!;
    expect(detail.samples).toHaveLength(3);
    expect(detail.group.mergedFrom).toEqual([a.groupId]);
  });

  it("bulk applies to many groups and reports failures", async () => {
    const a = await ingest({ message: "alpha" });
    const b = await ingest({ message: "beta" });
    const result = await applyBulkErrorAction([a.groupId!, b.groupId!, "ffffffffffffffff"], { type: "resolve" }, ACTOR, store, NOW);
    expect(result.updated).toEqual([a.groupId, b.groupId]);
    expect(result.failed).toHaveLength(1);
    expect((await store.getGroup(a.groupId!))!.status).toBe("resolved");
  });
});

describe("trends, releases and digest", () => {
  it("sums events per day and per week and breaks down by release", async () => {
    await ingest({ release: "a".repeat(40) }, new Date("2026-10-20T08:00:00.000Z"));
    await ingest({ release: "a".repeat(40) });
    await ingest({ release: "b".repeat(40), message: "other" });
    const daily = await getErrorTrends({ periodDays: 3, splitBy: "release" }, store, NOW);
    expect(daily.series).toEqual([
      { bucket: "2026-10-19", events: 0, sessions: 0 },
      { bucket: "2026-10-20", events: 1, sessions: 0 },
      { bucket: "2026-10-21", events: 2, sessions: 0 },
    ]);
    expect(daily.breakdown).toEqual([{ key: "a".repeat(40), events: 2 }, { key: "b".repeat(40), events: 1 }]);
    const weekly = await getErrorTrends({ periodDays: 3, granularity: "week" }, store, NOW);
    expect(weekly.series).toEqual([{ bucket: "2026-10-19", events: 3, sessions: 0 }]);
  });

  it("release health lists new and regressed groups and compares with the previous release", async () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const first = await ingest({ release: A, message: "old problem" }, new Date("2026-10-20T08:00:00.000Z"));
    await applyErrorGroupAction(first.groupId!, { type: "resolve", release: A }, ACTOR, store, new Date("2026-10-20T09:00:00.000Z"));
    await ingest({ release: B, message: "old problem" }, new Date("2026-10-21T08:00:00.000Z"));
    await ingest({ release: B, message: "brand new" }, new Date("2026-10-21T09:00:00.000Z"));
    const health = (await getReleaseHealth({}, store, NOW))!;
    expect(health.current).toMatchObject({ release: B, events: 2, newGroupCount: 1, regressedGroupCount: 1 });
    expect(health.current.newGroups[0]!.title).toContain("brand new");
    expect(health.previous).toMatchObject({ release: A, events: 1 });
    expect(health.errorRatePerSession).toBeNull();
    expect(await getReleaseHealth({ release: "c".repeat(40) }, store, NOW)).toBeNull();
  });

  it("pipeline health reports the last processed report", async () => {
    expect((await getPipelineHealth(store)).lastReceivedAt).toBeNull();
    await ingest({ release: "a".repeat(40) });
    expect((await getPipelineHealth(store)).lastReceivedAt).toBe(NOW.toISOString());
  });

  it("digest lists new groups and the busiest of the last 24 hours", async () => {
    for (let i = 0; i < 3; i += 1) await ingest({ message: "busy" }, new Date("2026-10-21T06:00:00.000Z"));
    await ingest({ message: "quiet" }, new Date("2026-10-21T07:00:00.000Z"));
    await ingest({ message: "yesterday" }, new Date("2026-10-19T07:00:00.000Z"));
    const digest = await buildErrorDigest(store, NOW);
    expect(digest.newGroups.map((g) => g.title)).toEqual(expect.arrayContaining(["TypeError: busy", "TypeError: quiet"]));
    expect(digest.newGroups.some((g) => g.title.includes("yesterday"))).toBe(false);
    expect(digest.top[0]).toMatchObject({ title: "TypeError: busy", events24h: 3 });
  });
});
