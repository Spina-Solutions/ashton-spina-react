import "dotenv/config";
import { vikeHandler } from "./server/vike-handler";
import { tsRestHandler } from "./server/ts-rest-handler";
import { trackEventRouter } from "./server/analytics/track-event-route";
import { consentTallyRouter } from "./server/analytics/consent-tally";
import { clientErrorRouter } from "./server/errors/client-error-route";
import { replayRouter } from "./server/replay/replay-route";
import { recordingsRouter } from "./server/replay/recordings-route";
import { mcpHandler } from "./server/mcp/mcp-route";
import { reportError } from "./server/observability";
import { Hono } from "hono";
import { createHandler } from "@universal-middleware/hono";

const app = new Hono();

app.onError(async (err, c) => {
  await reportError(err, { area: "hono", path: new URL(c.req.url).pathname });
  return c.text("Something went wrong. Please try again.", 500);
});

/**
 * Browsers/extensions (e.g. React DevTools) may request source maps like `/installHook.js.map`
 * from the page origin. Those files are not part of the app; `serveStatic` / Vite already
 * serve real `.map` assets under `/assets/` etc. Anything else hitting this app should 404
 * instead of going through Vike (which can error and log a 500).
 */
app.use("*", async (c, next) => {
  const pathname = new URL(c.req.url).pathname;
  if (pathname.endsWith(".map")) {
    return new Response(null, { status: 404 });
  }
  await next();
});

// The site's own statistics, error reports and recordings (docs/observability.md)
app.route("/api/track-event", trackEventRouter);
app.route("/api/consent-tally", consentTallyRouter);
app.route("/api/client-error", clientErrorRouter);
app.route("/api/replay", replayRouter);
// Reading them back needs the key
app.route("/api/recordings", recordingsRouter);
app.all("/api/mcp", mcpHandler);

app.all("/api/*", createHandler(tsRestHandler)());

/**
 * Vike route
 *
 * @link {@see https://vike.dev}
 **/
app.all("*", createHandler(vikeHandler)());

export default app;
