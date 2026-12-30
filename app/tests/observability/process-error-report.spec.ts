import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createMemoryErrorStore, type ErrorStore } from "../../server/errors/error-groups-repository";
import { processErrorReport } from "../../server/errors/process-error-report";
import { applyErrorGroupAction } from "../../server/errors/error-groups";
import { makeReport } from "./helpers";

const NOW = new Date("2026-10-21T10:00:00.000Z");
let store: ErrorStore & { _items: Map<string, Record<string, unknown>> };
let publish: Mock<(subject: string, message: string) => Promise<void>>;
const noSymbolicate = async (frames: unknown[]) => ({ frames: frames as never, symbolicated: false });

const run = (report = makeReport(), over: { now?: Date; productionStage?: boolean } = {}) =>
  processErrorReport(report, { store, publish, symbolicate: noSymbolicate as never, now: () => over.now ?? NOW, productionStage: over.productionStage ?? true });

beforeEach(() => {
  store = createMemoryErrorStore();
  publish = vi.fn(async (_subject: string, _message: string) => {});
});

describe("processErrorReport", () => {
  it("drops noise without touching the store", async () => {
    const result = await run(makeReport({ message: "Failed to fetch dynamically imported module: x" }));
    expect(result).toMatchObject({ status: "dropped", alerts: [] });
    expect(store._items.size).toBe(0);
  });

  it("creates a group on the first event and stores a sample", async () => {
    const result = await run();
    expect(result).toMatchObject({ status: "processed", isNew: true, sampleStored: true });
    const group = await store.getGroup(result.groupId!);
    expect(group).toMatchObject({ status: "unresolved", count: 1, name: "TypeError", firstRelease: undefined });
    expect(group!.title).toContain("TypeError: Cannot read properties");
    expect(group!.browsers).toEqual({ Chrome: 1 });
    expect(group!.templates).toEqual({ job: 1 });
    const samples = await store.listEvents(result.groupId!, { limit: 10 });
    expect(samples).toHaveLength(1);
    expect(samples[0]!.ttl).toBeGreaterThan(NOW.getTime() / 1000 + 89 * 86_400);
  });

  it("stores React's component stack as componentFrames on the sample without changing the group", async () => {
    const plain = await run();
    const componentStack = "\n    at div\n    at HitCard (https://www.jobcrawls.com/assets/chunks/chunk-a.js:1:200)\n    at SrpApp (https://www.jobcrawls.com/assets/chunks/chunk-b.js:2:30)";
    const withStack = await run(makeReport({ componentStack }), { now: new Date("2026-10-21T10:05:00.000Z") });
    expect(withStack.groupId).toBe(plain.groupId);
    const [newest, oldest] = await store.listEvents(plain.groupId!, { limit: 10 });
    expect(newest!.componentFrames?.map((f) => f.fn)).toEqual(["HitCard", "SrpApp"]);
    expect(oldest).not.toHaveProperty("componentFrames");
  });

  it("groups the same error with different ids in the message and counts both", async () => {
    const a = await run(makeReport({ message: "Job 123 not rendered" }));
    const b = await run(makeReport({ message: "Job 456 not rendered" }));
    expect(b.groupId).toBe(a.groupId);
    expect((await store.getGroup(a.groupId!))!.count).toBe(2);
  });

  it("stores at most 50 samples per group per day while the counts keep going", async () => {
    let id = "";
    for (let i = 0; i < 55; i += 1) id = (await run()).groupId!;
    const group = await store.getGroup(id);
    expect(group!.count).toBe(55);
    expect(group!.daily["2026-10-21"]).toBe(55);
    expect(await store.listEvents(id, { limit: 100 })).toHaveLength(50);
  });

  it("counts a consented session once per day and never stores the raw session id on the group", async () => {
    const sessionId = "11111111-2222-4333-8444-555555555555";
    const a = await run(makeReport({ sessionId }));
    await run(makeReport({ sessionId }));
    await run(makeReport({ sessionId: "99999999-2222-4333-8444-555555555555" }));
    await run(makeReport());
    const group = (await store.getGroup(a.groupId!))!;
    expect(group.sessionsDaily["2026-10-21"]).toBe(2);
    expect(JSON.stringify([...store._items.values()].map((i) => Object.values(i).map((v) => (v instanceof Set ? [...v] : v))))).not.toContain(sessionId);
  });

  it("records the release, first and last, and a release record", async () => {
    const first = await run(makeReport({ release: "a".repeat(40) }));
    await run(makeReport({ release: "b".repeat(40) }), { now: new Date("2026-10-21T11:00:00.000Z") });
    const group = (await store.getGroup(first.groupId!))!;
    expect(group.firstRelease).toBe("a".repeat(40));
    expect(group.lastRelease).toBe("b".repeat(40));
    expect(Object.keys(group.releases)).toHaveLength(2);
    const releases = await store.listReleases();
    expect(releases.map((r) => [r.release.slice(0, 1), r.events, r.newGroups]).sort()).toEqual([["a", 1, 1], ["b", 1, 0]]);
  });

  describe("regressions", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);

    async function resolvedInA() {
      const first = await run(makeReport({ release: A }));
      await applyErrorGroupAction(first.groupId!, { type: "resolve", release: A }, { actor: "ashton@example.com", source: "backoffice" }, store, NOW);
      return first.groupId!;
    }

    it("reopens a resolved group on an event from a newer release, records history and alerts", async () => {
      const id = await resolvedInA();
      const result = await run(makeReport({ release: B }), { now: new Date("2026-10-21T12:00:00.000Z") });
      expect(result.regressed).toBe(true);
      expect(result.alerts).toContain("regression");
      const group = (await store.getGroup(id))!;
      expect(group.status).toBe("unresolved");
      expect(group.lastRegressedRelease).toBe(B);
      expect((await store.listHistory(id, 10)).map((h) => h.type)).toContain("regressed");
      expect(publish).toHaveBeenCalledWith(expect.stringContaining("regressed"), expect.stringContaining(`get_error_group ${id}`));
    });

    it("stays resolved for an event from the release it was resolved in", async () => {
      const id = await resolvedInA();
      const result = await run(makeReport({ release: A }));
      expect(result.regressed).toBe(false);
      expect((await store.getGroup(id))!.status).toBe("resolved");
    });

    it("does not reopen for an older release (a stale tab)", async () => {
      // B is seen first (older), A afterwards (newer) and is the one the group is resolved in.
      await store.touchRelease(B, new Date("2026-10-20T00:00:00.000Z"), false);
      await store.touchRelease(A, new Date("2026-10-21T00:00:00.000Z"), false);
      const first = await run(makeReport({ release: A }));
      await applyErrorGroupAction(first.groupId!, { type: "resolve", release: A }, { actor: "x", source: "backoffice" }, store, NOW);
      const result = await run(makeReport({ release: B }));
      expect(result.regressed).toBe(false);
      expect((await store.getGroup(first.groupId!))!.status).toBe("resolved");
    });
  });

  it("follows a merge to the target group", async () => {
    const a = await run(makeReport({ message: "alpha failure" }));
    const b = await run(makeReport({ message: "beta failure" }));
    await applyErrorGroupAction(a.groupId!, { type: "merge", targetGroupId: b.groupId! }, { actor: "x", source: "backoffice" }, store, NOW);
    const again = await run(makeReport({ message: "alpha failure" }));
    expect(again.groupId).toBe(b.groupId);
    expect((await store.getGroup(b.groupId!))!.count).toBe(3);
  });

  it("reopens a group ignored until N more events once it reaches the count", async () => {
    const first = await run();
    await applyErrorGroupAction(first.groupId!, { type: "ignore", untilEvents: 2 }, { actor: "x", source: "backoffice" }, store, NOW);
    await run();
    expect((await store.getGroup(first.groupId!))!.status).toBe("ignored");
    await run();
    expect((await store.getGroup(first.groupId!))!.status).toBe("unresolved");
  });

  it("sends no alerts outside production", async () => {
    for (let i = 0; i < 4; i += 1) await run(makeReport(), { productionStage: false });
    expect(publish).not.toHaveBeenCalled();
  });

  it("alerts once for a new group that reaches 3 events, never a stack or payload", async () => {
    await run();
    await run();
    expect(publish).not.toHaveBeenCalled();
    const third = await run(makeReport({ path: "/fi/job/secret-path" }));
    expect(third.alerts).toEqual(["new"]);
    await run();
    expect(publish).toHaveBeenCalledTimes(1);
    const [subject, text] = publish.mock.calls[0] as [string, string];
    expect(subject).toMatch(/^New error:/);
    expect(text).toContain("3 events");
    expect(text).toContain("get_error_group ");
    expect(text).not.toContain("Ab12Cd34");
    expect(text).not.toContain(":10:20");
    expect(text).not.toContain("secret-path");
  });

  it("survives a failing alert publish", async () => {
    publish.mockRejectedValueOnce(new Error("sns down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await run();
    await run();
    await expect(run()).resolves.toMatchObject({ status: "processed" });
  });
});
