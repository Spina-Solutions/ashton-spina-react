/**
 * The error report: one shape shared by the browser reporter (error-reporter.ts), the static-page
 * inline script (build-static-page-activity-script.ts), POST /api/client-error and the server-side
 * ingest (server/errors/ingest-server-error.ts). Spec: docs/specs/features/14-first-party-analytics-and-errors.md, B1.
 *
 * Parsing never rejects a report for being too long: free text is scrubbed of email addresses and
 * personal id numbers and truncated, arrays are cut to their newest entries, and the path loses its
 * query string and hash. Only a report that is not an object at all is refused. The route caps the
 * raw body at ERROR_REPORT_MAX_BODY_BYTES before this runs.
 */
import { z } from "zod";

export {
  ERROR_REPORT_MAX_BODY_BYTES,
  ERROR_REPORT_MAX_BREADCRUMBS,
  ERROR_REPORT_MAX_STACK_CHARS,
  ERROR_REPORT_MAX_MESSAGE_CHARS,
  scrubPii,
  stripQueryAndHash,
} from "./error-report-limits";
import {
  ERROR_REPORT_MAX_BREADCRUMBS,
  ERROR_REPORT_MAX_MESSAGE_CHARS,
  ERROR_REPORT_MAX_STACK_CHARS,
  scrubPii,
  stripQueryAndHash,
} from "./error-report-limits";

const text = (max: number) => z.string().transform((s) => scrubPii(s).slice(0, max));

/** Flat key/value bag: primitives only, short, at most `maxEntries`. Anything else is dropped. */
function cleanBag(value: Record<string, unknown>, maxEntries: number): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, v] of Object.entries(value)) {
    if (Object.keys(out).length >= maxEntries) break;
    if (typeof v === "string") out[key.slice(0, 40)] = scrubPii(v).slice(0, 100);
    else if (typeof v === "number" && Number.isFinite(v)) out[key.slice(0, 40)] = v;
    else if (typeof v === "boolean") out[key.slice(0, 40)] = v;
  }
  return out;
}

const breadcrumbSchema = z.object({
  ts: z.number().int().nonnegative().optional().catch(undefined),
  category: text(40).catch("default"),
  message: text(200).catch(""),
  level: z.enum(["info", "warning", "error"]).optional().catch(undefined),
  data: z
    .record(z.string(), z.unknown())
    .optional()
    .transform((d) => (d ? cleanBag(d, 8) : undefined))
    .catch(undefined),
});

export type ErrorBreadcrumb = z.infer<typeof breadcrumbSchema>;

export const errorReportSchema = z.object({
  /** "error" carries an exception; "message" is a captured message (console.error forwarding etc.). */
  kind: z.enum(["error", "message"]).catch("error"),
  level: z.enum(["fatal", "error", "warning", "info"]).catch("error"),
  name: z
    .string()
    .transform((s) => scrubPii(s).slice(0, 100) || "Error")
    .catch("Error"),
  message: text(ERROR_REPORT_MAX_MESSAGE_CHARS).catch(""),
  stack: text(ERROR_REPORT_MAX_STACK_CHARS).optional().catch(undefined),
  /**
   * React's component stack for errors from a React root (onRecoverableError / onUncaughtError):
   * which component a hydration mismatch or render crash happened in. Same frame format as `stack`,
   * so the processor source-maps it the same way. Never used for grouping.
   */
  componentStack: text(ERROR_REPORT_MAX_STACK_CHARS).optional().catch(undefined),
  path: z
    .string()
    .transform(stripQueryAndHash)
    .catch("/"),
  release: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional()
    .catch(undefined),
  locale: z
    .string()
    .regex(/^[a-z]{2}(-[A-Za-z]{2,4})?$/)
    .optional()
    .catch(undefined),
  /**
   * app = the React bundle, static = inline script on web-static pages, server = SSR / API handler,
   * mobile = the Expo app (apps/mobile/src/monitoring/error-reporter.ts, spec 18).
   */
  source: z.enum(["app", "static", "server", "mobile"]).catch("app"),
  isLoggedIn: z.boolean().optional().catch(undefined),
  /** The jc_sid session id. Only ever present when the visitor gave analytics consent. */
  sessionId: z
    .string()
    .regex(/^[A-Za-z0-9-]{8,64}$/)
    .optional()
    .catch(undefined),
  tags: z
    .record(z.string(), z.unknown())
    .transform((t) => cleanBag(t, 10))
    .catch({}),
  breadcrumbs: z
    .preprocess(
      (v) => (Array.isArray(v) ? v.slice(-ERROR_REPORT_MAX_BREADCRUMBS) : []),
      z.array(breadcrumbSchema),
    )
    .catch([]),
});

export type ErrorReport = z.infer<typeof errorReportSchema>;

export type ParsedErrorReport = { ok: true; report: ErrorReport } | { ok: false };

export function parseErrorReport(raw: unknown): ParsedErrorReport {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false };
  const result = errorReportSchema.safeParse(raw);
  return result.success ? { ok: true, report: result.data } : { ok: false };
}

/** Byte length of a string as UTF-8 (the 32 KB body cap is on bytes, not characters). */
export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}
