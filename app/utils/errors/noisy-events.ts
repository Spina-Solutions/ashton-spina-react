/**
 * Central list of patterns for events that are expected, environmental, or duplicated
 * (e.g. console forwarding) and should not be reported to the error pipeline. Used by
 * error-filters.ts (every report) and the console hooks in pages/+client.ts.
 *
 * Keep in sync with tests in __tests__/noisy-events.test.ts.
 */

import { isExpectedEnvironmentErrorMessage } from "./expected-environment-error";

const NOISY_MESSAGE_SUBSTRINGS = [
  // Vite / webpack: stale tab after deploy, CDN blips, ad blockers
  "Failed to fetch dynamically imported module",
  "Importing a module script failed",
  "error loading dynamically imported module",
  "Loading CSS chunk",
  "Loading chunk",

  // ErrorBoundary logs three separate console.error lines; we still capture the real exception elsewhere when needed
  "[ErrorBoundary]",

  // Intentional diagnostic when CSR/slim payload has no SSR search blob — not an application failure
  "[LayoutContent] pageContext.data missing initialQuery/initialResults",
  "⚠️ [LayoutContent]",

  // User-state client sync: noisy paths; saved-job API failures are reported via captureSavedJobUserStateSyncFailure
  "[user-state] Failed to sync",
  "[user-state] Local state doesn't match expected applicationState",
  "[user-state] Failed to sync local entry",
  "[user-state] Failed to record viewed job locally",
  "[user-state] Failed to add applied job locally",
  "[user-state] Failed to remove applied job locally",
  "[syncApplicationStateToBackend]",

  // Algolia proxy: upstream 502/timeout — operational noise unless volume spikes
  "[algolia-proxy-client]",

  // SearchProvider logs expected Algolia/network failures at warn level
  "[SearchProvider] Search degraded",
  "[SearchProvider] Map search degraded",

  // rrweb's own console warning while it records a page that is changing: the visitor sees nothing
  "Couldn't record new node.",
] as const;

function textMatchesNoisySubstring(text: string): boolean {
  if (isExpectedEnvironmentErrorMessage(text)) {
    return true;
  }
  return NOISY_MESSAGE_SUBSTRINGS.some((s) => text.includes(s));
}

/**
 * Used by production console.error / console.warn hooks in +client.ts
 * to avoid forwarding known-noisy logs to the error pipeline.
 */
export function isNoisyConsoleMessage(message: string): boolean {
  if (!message) return false;
  if (textMatchesNoisySubstring(message)) return true;
  if (message.includes("chrome-extension://")) return true;
  return false;
}

function collectEventText(event: Record<string, unknown>): string[] {
  const parts: string[] = [];

  if (typeof event.message === "string") {
    parts.push(event.message);
  }

  const logentry = event.logentry as { formatted?: string; message?: string } | undefined;
  if (typeof logentry?.formatted === "string") {
    parts.push(logentry.formatted);
  }
  if (typeof logentry?.message === "string") {
    parts.push(logentry.message);
  }

  const values = (event.exception as { values?: Array<{ value?: string; type?: string }> } | undefined)?.values;
  if (Array.isArray(values)) {
    for (const ex of values) {
      if (typeof ex?.value === "string") {
        parts.push(ex.value);
      }
      if (typeof ex?.type === "string") {
        parts.push(ex.type);
      }
    }
  }

  return parts;
}

/**
 * Drop events (exceptions, messages, ErrorBoundary) that match known-noisy patterns. Takes the
 * `{ message, exception: { values: [{ type, value }] } }` shape error-filters.ts builds.
 */
export function shouldDropNoisyEvent(event: unknown): boolean {
  if (!event || typeof event !== "object") {
    return false;
  }
  const e = event as Record<string, unknown>;

  const values = (e.exception as { values?: Array<{ value?: string; type?: string }> } | undefined)?.values;
  if (Array.isArray(values)) {
    for (const ex of values) {
      if (ex?.type === "ChunkLoadError") {
        return true;
      }
    }
  }

  for (const text of collectEventText(e)) {
    if (textMatchesNoisySubstring(text)) {
      return true;
    }
  }

  return false;
}
