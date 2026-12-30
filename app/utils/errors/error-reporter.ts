/**
 * First-party error reporter (spec 14, B1), which replaced Sentry. In the
 * browser it keeps a 30-entry breadcrumb ring buffer and posts reports to POST /api/client-error
 * (sendBeacon, falling back to fetch with keepalive). App code calls reportError / reportMessage /
 * addErrorBreadcrumb directly.
 *
 * Limits: 10 reports per page load, and one per fingerprint candidate (name + message + first
 * stack frame), so a render loop cannot flood the endpoint. The server limits per IP on top.
 *
 * Ported from jobcrawls (web-app/utils/errors/error-reporter.ts). One difference: jobcrawls sends
 * reports only with analytics consent; ashtonspina sends them from the production host regardless
 * (see reportingAllowed) and attaches the as_sid session id only with consent. The
 * as:error-reported window event is dispatched before any gate.
 *
 * Privacy: no user id, no email. The session id is attached only while isClientAnalyticsAllowed()
 * is true, which is what lets a sample link to that visit's events.
 * `extra` data passed to captureException is dropped on purpose; the one exception is React's
 * component stack (`context.componentStack`), which holds component names and bundle positions only.
 *
 * On the server this module forwards to a sink registered by server/errors/ingest-server-error.ts,
 * so SSR code that reports through this module is covered too.
 */
import { isClientAnalyticsAllowed, trackableEnvironment } from "../consent/consent";
import { isPrivatePath } from "../analytics/page-template";
import { getOrCreateSessionId } from "../analytics/ids";
import { ERROR_RELEASE } from "./release";
import { shouldDropErrorReport } from "./error-filters";
import {
  ERROR_REPORT_MAX_BREADCRUMBS,
  ERROR_REPORT_MAX_STACK_CHARS,
  ERROR_REPORT_MAX_MESSAGE_CHARS,
} from "./error-report-limits";
import type { ErrorBreadcrumb, ErrorReport } from "./error-report";

export const CLIENT_ERROR_ENDPOINT = "/api/client-error";
/** Window event fired for every real error, before the consent gate (the frustration detector and replay markers listen). */
export const ERROR_REPORTED_EVENT = "as:error-reported";
export const MAX_REPORTS_PER_PAGE = 10;

export interface ErrorContext {
  /** Only primitive `tags`, `level` and `componentStack` are used; anything else (such as `extra`) is ignored. */
  tags?: Record<string, unknown>;
  level?: string;
  /** React's errorInfo.componentStack, from a React root's error callbacks. */
  componentStack?: string;
  /** Send even in local dev (the backoffice testing page). */
  force?: boolean;
  [key: string]: unknown;
}

export interface BreadcrumbInput {
  category?: string;
  message?: string;
  level?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

const breadcrumbs: ErrorBreadcrumb[] = [];
const seenCandidates = new Set<string>();
let sentThisPage = 0;

type ServerSink = (input: { error: unknown; kind: "error" | "message"; level: string; message?: string; tags: Record<string, unknown> }) => void;
let serverSink: ServerSink | null = null;

/** Called by utils/shared/error-capture.ts at module load so SSR reports made here reach the pipeline. */
export function registerServerErrorSink(sink: ServerSink): void {
  serverSink = sink;
}

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

/**
 * Error reports go out from the production host whatever the cookie choice, as Sentry's did: they
 * read and write nothing on the device, carry no user id, and keeping the site working is the
 * legitimate interest the privacy page names. Only the session id needs consent (buildReport).
 * Locally the `as_analytics_dev=1` cookie turns reporting on (see consent.ts).
 */
function reportingAllowed(): boolean {
  // An error on a private page could quote what is on it.
  return trackableEnvironment() && !isPrivatePath(window.location.pathname);
}

export function addErrorBreadcrumb(input: BreadcrumbInput | string): void {
  if (!isBrowser()) return;
  try {
    const crumb = typeof input === "string" ? { message: input } : input;
    const level = crumb.level === "warning" || crumb.level === "error" ? crumb.level : "info";
    breadcrumbs.push({
      ts: Date.now(),
      category: String(crumb.category ?? "default").slice(0, 40),
      message: String(crumb.message ?? "").slice(0, 200),
      level,
      data: crumb.data ? (crumb.data as ErrorBreadcrumb["data"]) : undefined,
    });
    if (breadcrumbs.length > ERROR_REPORT_MAX_BREADCRUMBS) breadcrumbs.splice(0, breadcrumbs.length - ERROR_REPORT_MAX_BREADCRUMBS);
  } catch {
    // A breadcrumb must never break the app.
  }
}

/** A failed fetch, recorded by method and path only (never the query string or a body). */
export function addFetchFailureBreadcrumb(method: string, url: string, reason: string): void {
  let path = url;
  try {
    path = new URL(url, window.location.href).pathname;
  } catch {
    path = url.split(/[?#]/)[0] ?? url;
  }
  // The reporter's own beacons and the analytics beacon failing say nothing about the app.
  if (path === CLIENT_ERROR_ENDPOINT || path === "/api/track-event" || path === "/api/replay") return;
  addErrorBreadcrumb({ category: "fetch", level: "warning", message: `${method.toUpperCase()} ${path} failed`, data: { reason: reason.slice(0, 80) } });
}

function toErrorParts(error: unknown): { name: string; message: string; stack?: string } {
  if (error instanceof Error) return { name: error.name || "Error", message: error.message, stack: error.stack };
  if (typeof error === "string") return { name: "Error", message: error };
  if (error && typeof error === "object") {
    const e = error as { name?: unknown; message?: unknown; stack?: unknown };
    if (typeof e.message === "string") {
      return { name: typeof e.name === "string" ? e.name : "Error", message: e.message, stack: typeof e.stack === "string" ? e.stack : undefined };
    }
    try {
      return { name: "NonErrorThrown", message: JSON.stringify(error).slice(0, ERROR_REPORT_MAX_MESSAGE_CHARS) };
    } catch {
      return { name: "NonErrorThrown", message: String(error) };
    }
  }
  return { name: "NonErrorThrown", message: String(error) };
}

/** name + message + the first stack frame: the client-side dedupe key (the server fingerprints properly). */
export function fingerprintCandidate(name: string, message: string, stack?: string): string {
  const firstFrame = (stack ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^at\s|@/.test(l));
  return `${name}|${message}|${firstFrame ?? ""}`;
}

let readLoggedInHint: () => boolean | undefined = () => undefined;
/** pages/+client.ts tells the reporter how to see whether someone is signed in (never who). */
export function setLoggedInReader(reader: () => boolean | undefined): void {
  readLoggedInHint = reader;
}

function readLoggedIn(): boolean | undefined {
  try {
    return readLoggedInHint();
  } catch {
    return undefined;
  }
}

function normaliseLevel(level: unknown, fallback: ErrorReport["level"]): ErrorReport["level"] {
  return level === "fatal" || level === "error" || level === "warning" || level === "info" ? level : fallback;
}

function buildReport(kind: "error" | "message", parts: { name: string; message: string; stack?: string }, context: ErrorContext | undefined): Omit<ErrorReport, "path" | "tags" | "breadcrumbs"> & { path: string; tags: Record<string, unknown>; breadcrumbs: ErrorBreadcrumb[] } {
  let sessionId: string | undefined;
  try {
    if (isClientAnalyticsAllowed()) sessionId = getOrCreateSessionId();
  } catch {
    sessionId = undefined;
  }
  return {
    kind,
    level: normaliseLevel(context?.level, "error"),
    name: parts.name,
    message: parts.message.slice(0, ERROR_REPORT_MAX_MESSAGE_CHARS),
    stack: parts.stack?.slice(0, ERROR_REPORT_MAX_STACK_CHARS),
    componentStack: typeof context?.componentStack === "string" ? context.componentStack.slice(0, ERROR_REPORT_MAX_STACK_CHARS) : undefined,
    path: window.location.pathname,
    release: ERROR_RELEASE,
    locale: document.documentElement.getAttribute("lang") || undefined,
    source: "app",
    isLoggedIn: readLoggedIn(),
    sessionId,
    tags: context?.tags && typeof context.tags === "object" ? context.tags : {},
    breadcrumbs: breadcrumbs.slice(),
  };
}

function send(report: unknown): void {
  const body = JSON.stringify(report);
  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      if (navigator.sendBeacon(CLIENT_ERROR_ENDPOINT, new Blob([body], { type: "application/json" }))) return;
    }
    void fetch(CLIENT_ERROR_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    // Reporting is best effort.
  }
}

function submit(kind: "error" | "message", parts: { name: string; message: string; stack?: string }, context: ErrorContext | undefined): void {
  const report = buildReport(kind, parts, context);
  if (shouldDropErrorReport({ ...report, tags: report.tags })) return;
  // Before the consent gate, the dev switch and the per-page limits: the frustration detector (error clicks) and the replay recorder
  // (error markers) want every real error, also the repeats this reporter does not resend.
  try {
    window.dispatchEvent(new CustomEvent(ERROR_REPORTED_EVENT, { detail: { name: parts.name, message: report.message.slice(0, 120) } }));
  } catch {
    // CustomEvent missing: markers are optional.
  }
  if (!context?.force && !reportingAllowed()) return;
  if (sentThisPage >= MAX_REPORTS_PER_PAGE) return;
  const candidate = fingerprintCandidate(parts.name, parts.message, parts.stack);
  if (seenCandidates.has(candidate)) return;
  seenCandidates.add(candidate);
  sentThisPage += 1;
  send(report);
}

export function reportError(error: unknown, context?: ErrorContext): void {
  try {
    if (!isBrowser()) {
      serverSink?.({ error, kind: "error", level: String(context?.level ?? "error"), tags: context?.tags ?? {} });
      return;
    }
    submit("error", toErrorParts(error), context);
  } catch {
    // A failing report must never break the app.
  }
}

export function reportMessage(message: string, context?: ErrorContext | string): void {
  try {
    const ctx: ErrorContext | undefined = typeof context === "string" ? { level: context } : context;
    if (!isBrowser()) {
      serverSink?.({ error: undefined, kind: "message", level: String(ctx?.level ?? "info"), message, tags: ctx?.tags ?? {} });
      return;
    }
    submit("message", { name: "Message", message }, ctx);
  } catch {
    // A failing report must never break the app.
  }
}

let handlersInstalled = false;

const REJECTION_DETAIL_MAX_CHARS = 120;

/**
 * What an unhandledrejection carried, as something that groups meaningfully. Error instances, error-like
 * objects (DOMException, anything with a string message) and strings already report well, so they pass
 * through. The rest used to collapse into one generic "Unhandled promise rejection": a rejection with no
 * reason at all, a DOM Event (a failed image/script load or IndexedDB request rejected as-is), or a plain
 * object. Those now say what they were, using only structural facts (type, tag name, constructor name,
 * key names), never the values, which could carry personal data.
 */
export function describeRejectionReason(reason: unknown): unknown {
  if (reason instanceof Error || typeof reason === "string") return reason;
  if (reason === undefined || reason === null) return new Error(`Unhandled promise rejection (reason: ${reason})`);
  if (typeof reason === "object") {
    const r = reason as { message?: unknown; type?: unknown; target?: unknown; constructor?: { name?: unknown } };
    if (typeof r.message === "string") return reason;
    const ctor = typeof r.constructor?.name === "string" && r.constructor.name ? r.constructor.name : "Object";
    if (typeof r.type === "string") {
      const tag = (r.target as { tagName?: unknown } | null | undefined)?.tagName;
      const where = typeof tag === "string" ? ` on <${tag.toLowerCase()}>` : "";
      return new Error(`Unhandled promise rejection with ${ctor} of type "${r.type.slice(0, 40)}"${where}`);
    }
    // Key names only, never values: an arbitrary object can carry personal data the scrubber misses.
    const keys = Object.keys(reason).slice(0, 8).join(", ").slice(0, REJECTION_DETAIL_MAX_CHARS);
    return new Error(`Unhandled promise rejection with ${ctor}${keys ? ` {${keys}}` : ""}`);
  }
  return new Error(`Unhandled promise rejection (${typeof reason}: ${String(reason).slice(0, REJECTION_DETAIL_MAX_CHARS)})`);
}

/**
 * window 'error' and 'unhandledrejection' listeners, added with addEventListener so they sit beside
 * (never replace) any other handlers. Also records page navigations as breadcrumbs.
 */
export function installGlobalErrorHandlers(): void {
  if (!isBrowser() || handlersInstalled) return;
  handlersInstalled = true;
  addErrorBreadcrumb({ category: "navigation", message: `load ${window.location.pathname}` });
  window.addEventListener("error", (event: ErrorEvent) => {
    // Resource load failures (img, script tags) do not bubble to window; only script errors do.
    if (event.error) {
      reportError(event.error);
      return;
    }
    if (!event.message) return;
    const where = event.filename ? `\n    at ${event.filename}:${event.lineno}:${event.colno}` : "";
    reportError({ name: "Error", message: event.message, stack: `Error: ${event.message}${where}` });
  });
  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    reportError(describeRejectionReason(event.reason));
  });
  window.addEventListener("popstate", () => addErrorBreadcrumb({ category: "navigation", message: `popstate ${window.location.pathname}` }));
}

export function resetErrorReporterForTests(): void {
  breadcrumbs.length = 0;
  seenCandidates.clear();
  sentThisPage = 0;
  serverSink = null;
  handlersInstalled = false;
}
