import { describe, expect, it } from "vitest";
import type { ErrorGroup } from "../../server/errors/types";
import { decideAlerts, medianHourlyCount } from "../../server/errors/error-alerts";
import { hourKey } from "../../server/errors/error-groups-repository";

const NOW = new Date("2026-10-21T10:30:00.000Z");

function group(over: Partial<ErrorGroup> = {}): ErrorGroup {
  return {
    groupId: "0123456789abcdef",
    status: "unresolved",
    title: "TypeError: x is undefined",
    name: "TypeError",
    culprit: "job / assets/chunks/job.js in renderJob",
    level: "error",
    firstSeen: "2026-10-21T10:10:00.000Z",
    lastSeen: "2026-10-21T10:29:00.000Z",
    count: 1,
    mergedFrom: [],
    daily: {},
    sessionsDaily: {},
    hourly: {},
    browsers: {},
    templates: {},
    releases: {},
    ...over,
  };
}

const kinds = (g: ErrorGroup, extra: Partial<Parameters<typeof decideAlerts>[0]> = {}) =>
  decideAlerts({ group: g, now: NOW, productionStage: true, ...extra }).map((d) => d.kind);

describe("decideAlerts: new group", () => {
  it("fires at 3 events within the hour", () => {
    expect(kinds(group({ count: 2 }))).toEqual([]);
    expect(kinds(group({ count: 3 }))).toEqual(["new"]);
  });
  it("fires at 2 sessions with fewer events", () => {
    expect(kinds(group({ count: 2, sessionsDaily: { "2026-10-21": 2 } }))).toEqual(["new"]);
  });
  it("does not fire once the group is more than an hour old", () => {
    expect(kinds(group({ count: 9, firstSeen: "2026-10-21T08:00:00.000Z" }))).toEqual([]);
  });
  it("does not fire for a resolved or ignored group", () => {
    expect(kinds(group({ count: 9, status: "resolved" }))).toEqual([]);
    expect(kinds(group({ count: 9, status: "ignored" }))).toEqual([]);
  });
});

describe("decideAlerts: regression", () => {
  it("fires when the processor reopened the group", () => {
    const decisions = decideAlerts({ group: group({ firstSeen: "2026-09-01T00:00:00.000Z", count: 40 }), now: NOW, productionStage: true, regressed: true, regressedInRelease: "abc" });
    expect(decisions.map((d) => d.kind)).toEqual(["regression"]);
    expect(decisions[0]!.text).toContain("release abc");
  });
});

describe("decideAlerts: spike", () => {
  const old = { firstSeen: "2026-09-01T00:00:00.000Z" };
  it("needs 20 events in the hour", () => {
    expect(kinds(group({ ...old, hourly: { [hourKey(NOW)]: 19 } }))).toEqual([]);
    expect(kinds(group({ ...old, hourly: { [hourKey(NOW)]: 20 } }))).toEqual(["spike"]);
  });
  it("needs 10x the 7 day hourly median", () => {
    const hourly: Record<string, number> = { [hourKey(NOW)]: 40 };
    for (let i = 1; i < 24 * 7; i += 1) hourly[hourKey(new Date(NOW.getTime() - i * 3_600_000))] = 5;
    expect(medianHourlyCount(group({ hourly }), NOW)).toBe(5);
    expect(kinds(group({ ...old, hourly }))).toEqual([]);
    hourly[hourKey(NOW)] = 50;
    expect(kinds(group({ ...old, hourly }))).toEqual(["spike"]);
  });
});

describe("decideAlerts: text and gating", () => {
  it("sends nothing outside production", () => {
    expect(decideAlerts({ group: group({ count: 5 }), now: NOW, productionStage: false })).toEqual([]);
  });
  it("carries title, count, culprit and the group id only", () => {
    const [d] = decideAlerts({ group: group({ count: 5 }), now: NOW, productionStage: true });
    expect(d!.text).toContain("TypeError: x is undefined");
    expect(d!.text).toContain("5 events");
    expect(d!.text).toContain("Culprit: job / assets/chunks/job.js in renderJob");
    expect(d!.text).toContain("get_error_group 0123456789abcdef");
  });
});
