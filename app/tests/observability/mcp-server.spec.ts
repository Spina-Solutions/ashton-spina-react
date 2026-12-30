import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSiteMcpServer } from "../../server/mcp/mcp-server";
import { createMemoryProductEventStore, newEventId, setProductEventStoreForTests } from "../../server/analytics/product-events-store";
import { createMemoryErrorStore, setErrorStoreForTests } from "../../server/errors/error-groups-repository";
import { processErrorReport } from "../../server/errors/process-error-report";
import { makeReport } from "./helpers";

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createSiteMcpServer().connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return client;
}
const text = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);

beforeEach(() => {
  setProductEventStoreForTests(createMemoryProductEventStore());
  setErrorStoreForTests(createMemoryErrorStore());
});

describe("ashtonspina MCP server", () => {
  it("lists the error and analytics tools", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_consent_rate", "get_error_group", "get_error_trends", "get_event_counts", "get_frustration_signals", "get_funnel", "get_growth_days", "get_release_health", "get_replay_narratives", "get_replay_summary", "get_retention", "get_top_pages", "get_traffic_summary", "get_web_vitals", "list_error_groups", "list_replays", "query_product_events", "update_error_group",
    ]);
  });

  it("reads back a processed error and a stored event", async () => {
    await processErrorReport(makeReport({ message: "boom from the test" }), { symbolicate: async (f) => ({ frames: f, symbolicated: false }), publish: async () => {} });
    const now = new Date();
    const store = createMemoryProductEventStore();
    setProductEventStoreForTests(store);
    await store.put({ bucketKey: "visitor:x", eventId: newEventId(now), dayBucket: now.toISOString().slice(0, 10), timestamp: now.toISOString(), eventName: "run_started", params: { language: "fi" }, signedIn: false, ttl: 0 });

    const client = await connect();
    const groups = text(await client.callTool({ name: "list_error_groups", arguments: {} }));
    expect(groups.groups[0].title).toContain("boom from the test");
    const counts = text(await client.callTool({ name: "get_event_counts", arguments: { days: 1 } }));
    expect(counts.totals).toEqual([{ event: "run_started", events: 1, visitors: 1 }]);
  });
});
