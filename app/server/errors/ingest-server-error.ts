/**
 * Server-side entry into the error pipeline (spec 14, B1): utils/shared/error-capture.ts calls this
 * from captureError / captureMessage with no HTTP hop, and server/errors/report-crash.ts from the
 * Lambda entries' last-resort catch blocks. Fire-and-forget safe:
 * the returned promise can be awaited but never rejects.
 *
 * A per-container cap keeps a failing loop from flooding the queue.
 */
import { randomUUID } from "node:crypto";
import { parseErrorReport, type ErrorReport } from "../../utils/errors/error-report";
import { shouldDropErrorReport } from "../../utils/errors/error-filters";
import { ERROR_RELEASE } from "../../utils/errors/release";
import { pageTemplateForPath } from "../../utils/analytics/page-template";
import type { QueuedErrorReport } from "./types";
import { enqueueErrorReport } from "./enqueue-error-report";
import { registerServerErrorSink } from "../../utils/errors/error-reporter";

const MAX_PER_MINUTE = 30;
let windowStart = 0;
let inWindow = 0;

export interface ServerErrorInput {
  error?: unknown;
  kind: "error" | "message";
  level?: string;
  message?: string;
  tags?: Record<string, unknown>;
  /** The request path, without query, when the caller knows it. */
  path?: string;
}

/**
 * Every server that carries the pipeline reports: in AWS that is the RequestHandler (the only
 * function with OBSERVABILITY_PREFIX and queue access); locally reports are processed inline in
 * memory. DISABLE_ERROR_REPORTING=1 turns it off (scripts, tests that do not want it).
 */
export function isServerIngestEnabled(): boolean {
  return process.env.DISABLE_ERROR_REPORTING !== "1";
}

function underRateCap(now: number): boolean {
  if (now - windowStart > 60_000) {
    windowStart = now;
    inWindow = 0;
  }
  inWindow += 1;
  return inWindow <= MAX_PER_MINUTE;
}

export function buildServerReport(input: ServerErrorInput): ErrorReport | null {
  const err = input.error;
  const isError = err instanceof Error;
  const parsed = parseErrorReport({
    kind: input.kind,
    level: input.level === "warning" || input.level === "info" || input.level === "fatal" ? input.level : "error",
    name: isError ? err.name : input.kind === "message" ? "Message" : "Error",
    message: isError ? err.message : (input.message ?? (typeof err === "string" ? err : "")),
    stack: isError ? err.stack : undefined,
    path: input.path ?? "/",
    release: ERROR_RELEASE,
    source: "server",
    tags: input.tags ?? {},
    breadcrumbs: [],
  });
  return parsed.ok ? parsed.report : null;
}

export async function ingestServerError(input: ServerErrorInput, now: () => number = Date.now): Promise<void> {
  try {
    if (!isServerIngestEnabled()) return;
    const report = buildServerReport(input);
    if (!report || shouldDropErrorReport(report)) return;
    if (!underRateCap(now())) return;
    const queued: QueuedErrorReport = {
      ...report,
      eventId: randomUUID(),
      receivedAt: new Date(now()).toISOString(),
      origin: "server",
      pageTemplate: report.path === "/" ? undefined : pageTemplateForPath(report.path),
    };
    await enqueueErrorReport(queued);
  } catch (err) {
    console.error("[error-tracking] server ingest failed", err);
  }
}

export function resetServerIngestForTests(): void {
  windowStart = 0;
  inWindow = 0;
}

// SSR code that calls reportError/reportMessage from utils/errors/error-reporter.ts lands here.
registerServerErrorSink((input) => {
  void ingestServerError({ error: input.error, kind: input.kind, level: input.level, message: input.message, tags: input.tags });
});
