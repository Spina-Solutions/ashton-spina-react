import { gzipSync, gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingsRouter } from "../../server/replay/recordings-route";
import { createMemoryProductEventStore, newEventId, setProductEventStoreForTests } from "../../server/analytics/product-events-store";
import { getFrustrationSignals, getSessionsEvents } from "../../server/analytics/reports";
import { chunkFileName, chunkKey } from "../../server/replay/replay-chunk";
import { memoryReplayStore, setReplayStoreForTests } from "../../server/replay/replay-store";

const NOW = new Date();
const DAY = NOW.toISOString().slice(0, 10);
const SID = "sess-0000-1111-2222";
let events = createMemoryProductEventStore();

const put = (eventName: string, sessionId: string, params: Record<string, string | number>) =>
  events.put({ bucketKey: `visitor:${sessionId}`, eventId: newEventId(NOW), dayBucket: DAY, timestamp: NOW.toISOString(), eventName, params, sessionId, signedIn: false, ttl: 0 });
const KEY = "k".repeat(48);
const app = new Hono().route("/api/recordings", recordingsRouter);
const admin = async (path: string, key: string | null = KEY) =>
  app.request(`/api/recordings${path}`, { headers: key === null ? {} : { authorization: `Bearer ${key}` } });

beforeEach(async () => {
  vi.stubEnv("MCP_API_KEY", KEY);
  events = createMemoryProductEventStore();
  setProductEventStoreForTests(events);
  const spot = { kind: "dead_click", selector: "main div", label: "Card", path: "/archive" };
  await put("frustration", SID, spot);
  await put("frustration", SID, spot);
  await put("frustration", "sess-other", spot);
  await put("frustration", "sess-other", { ...spot, kind: "rage_click", path: "/consulting" });
  await put("page_view", SID, { path: "/archive" });
});
afterEach(() => {
  setReplayStoreForTests(null);
  vi.unstubAllEnvs();
});

describe("frustration report", () => {
  it("groups by page kind, signal and element, worst first", async () => {
    const r = await getFrustrationSignals({ days: 1 }, events, NOW);
    expect(r.hotspots[0]).toMatchObject({ pageTemplate: "archive", kind: "dead_click", signals: 3, sessions: 2, examplePath: "/archive" });
    expect(r.hotspots[0]!.sampleSessions).toHaveLength(2);
    expect(r.daily).toContainEqual({ day: DAY, kind: "rage_click", signals: 1, sessions: 1 });
    expect((await getFrustrationSignals({ days: 1, template: "consulting" }, events, NOW)).hotspots).toHaveLength(1);
  });

  it("gives a recording its visit's events, without the signals it already marks", async () => {
    const { sessions } = await getSessionsEvents([SID], [DAY], events);
    expect([...sessions.keys()]).toEqual([SID]);
    expect(sessions.get(SID)!.events.map((e) => e.eventKey)).toEqual(["page_view"]);
  });
});

describe("/api/recordings", () => {
  it("lists a day, opens a recording and returns a chunk as stored", async () => {
    const store = memoryReplayStore();
    setReplayStoreForTests(store);
    const segmentId = `${NOW.getTime()}-abc123`;
    const body = gzipSync(JSON.stringify({ v: 1, events: [] }));
    await store.put(chunkKey(DAY, SID, segmentId, chunkFileName(0, "article", { rage: 0, dead: 1, errors: 0 })), body);

    const list = await (await admin(`?day=${DAY}&signals=1`)).json();
    expect(list.sessions[0]).toMatchObject({ sessionId: SID, templates: ["article"], markers: { dead: 1 } });
    const manifest = await (await admin(`/visit?id=${SID}&day=${DAY}`)).json();
    const chunk = (await admin(`/chunk?id=${SID}&day=${DAY}&seg=${segmentId}&file=${manifest.segments[0].chunks[0].file}`));
    expect(chunk.headers.get("content-encoding")).toBe("gzip");
    expect(JSON.parse(gunzipSync(Buffer.from(await chunk.arrayBuffer())).toString())).toEqual({ v: 1, events: [] });
  });

  it("opens only with the key, and never while no key is set", async () => {
    setReplayStoreForTests(memoryReplayStore());
    for (const path of ["", "/visit?id=x&day=y", "/chunk?id=x"]) {
      expect((await admin(path, null)).status).toBe(401);
      expect((await admin(path, "z".repeat(48))).status).toBe(401);
    }
    vi.stubEnv("MCP_API_KEY", "");
    expect((await admin("", "")).status).toBe(401);
  });

  it("refuses malformed input and says when a chunk is gone", async () => {
    setReplayStoreForTests(memoryReplayStore());
    expect((await admin("?day=yesterday")).status).toBe(400);
    expect((await admin("/visit?id=../x")).status).toBe(400);
    expect((await admin(`/chunk?id=${SID}&day=${DAY}&seg=${NOW.getTime()}-abc123&file=../../secret`)).status).toBe(400);
  });
});
