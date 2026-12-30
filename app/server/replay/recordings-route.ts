/**
 * /api/recordings: what the private /recordings page reads. Needs the same key as the MCP
 * endpoint (`Authorization: Bearer <MCP_API_KEY>`); without the key set it is closed.
 *
 *   GET /            the recordings of one day (?day= &signals=1 &template=)
 *   GET /visit       one recording's page loads and chunks (?id= &day=)
 *   GET /chunk       one chunk, still gzipped (?id= &day= &seg= &file=)
 */
import { Hono } from "hono";
import { hasBearerKey } from "../bearer-key";
import { getReplayChunk, getReplayManifest, listReplays } from "./replays";

const NOT_STORED = { "Cache-Control": "private, no-store" };

export const recordingsRouter = new Hono();

recordingsRouter.use("*", async (c, next) => {
  if (!hasBearerKey(c.req.header("authorization"), process.env.MCP_API_KEY)) {
    return c.json({ error: "unauthorized" }, 401, NOT_STORED);
  }
  await next();
});

recordingsRouter.onError((err, c) => {
  // The readers throw "Invalid ..." for an id, day or file name that is not one.
  if (err.message.startsWith("Invalid")) return c.json({ error: "bad_request" }, 400, NOT_STORED);
  console.error("[recordings]", err);
  return c.json({ error: "unavailable" }, 500, NOT_STORED);
});

recordingsRouter.get("/", async (c) => {
  const list = await listReplays({
    day: c.req.query("day") || new Date().toISOString().slice(0, 10),
    onlyWithSignals: c.req.query("signals") === "1",
    template: c.req.query("template")?.slice(0, 60) || undefined,
    limit: 200,
  });
  return c.json(list, 200, NOT_STORED);
});

recordingsRouter.get("/visit", async (c) => {
  const manifest = await getReplayManifest({ sessionId: c.req.query("id") ?? "", day: c.req.query("day") ?? "" });
  return c.json(manifest, 200, NOT_STORED);
});

recordingsRouter.get("/chunk", async (c) => {
  const chunk = await getReplayChunk({
    sessionId: c.req.query("id") ?? "",
    day: c.req.query("day") ?? "",
    segmentId: c.req.query("seg") ?? "",
    file: c.req.query("file") ?? "",
  });
  if (!chunk) return c.json({ error: "not_found" }, 404, NOT_STORED);
  return new Response(chunk as BodyInit, {
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", ...NOT_STORED },
  });
});
