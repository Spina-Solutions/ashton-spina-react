/**
 * Which error reports are noise and never leave the browser (saves the request) or get stored
 * (applied again on ingest and in the processor). Carried over from the old Sentry configs'
 * `ignoreErrors` / `beforeSend`; noisy-events.ts stays the single list of noisy message
 * substrings: this file imports it rather than copying it.
 */
import { shouldDropNoisyEvent } from "./noisy-events";
import type { ErrorReport } from "./error-report";

/** Union of the old browser and server `ignoreErrors` lists, plus the usual "Script error." filters. */
export const ERROR_IGNORE_PATTERNS: readonly RegExp[] = [
  /^Failed to fetch dynamically imported module/i,
  /Loading chunk \d+ failed/i,
  /^ChunkLoadError/i,
  /Importing a module script failed/i,
  /^Failed to fetch$/i,
  /^fetch failed$/i,
  /^Load failed$/i,
  /Unreachable hosts/i,
  /Terrain and hillshade are disabled/i,
  // A skipped or aborted view transition rejects its promises; the navigation itself is fine.
  /^AbortError: (Transition was skipped|Skipping view transition)/i,
  /Transition was aborted because of invalid state/i,
  // Benign layout notice browsers raise when an observer callback resizes what it observes.
  /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/i,
  // Devices without usable WebGL; the map components show their own error state instead.
  /Failed to initialize WebGL/i,
  /^UBO size \d+ exceeds device limit/i,
  // Wallet and other extension content scripts injected into the page.
  /window\.ethereum/i,
  /contentScriptData/,
  /^ObjectMultiplex - orphaned data/i,
  /Invalid call to runtime\.sendMessage\(\)/i,
  // Firefox for iOS injects its own reader-mode and YouTube helpers into every page and they throw
  // on ours ("window.__firefox__.reader", "Can't find variable: __firefox__"): 240+ reports from one
  // visit on 2026-11-12, and every click near one counted as an error click.
  /__firefox__/,
  // Cross-origin script errors carry no message or stack, so there is nothing to group on.
  /^Script error\.?$/i,
  /^Javascript error: Script error\.? on line 0$/i,
];

const EXTENSION_URL = /(chrome|moz|safari|safari-web)-extension:\/\//i;
/**
 * Safari hides an extension's script URL as `webkit-masked-url://hidden/`; page scripts are never
 * masked. Only the top frame counts: an extension that wraps a page API can also sit lower down in
 * the stack of an error that really is ours. Seen 2026-10-30: "undefined is not an object
 * (evaluating 'response.showSearchResults')" on iOS Safari, from an extension, not our code.
 */
const MASKED_URL = /webkit-masked-url:\/\//i;
function topFrameIsMasked(stack: string): boolean {
  const frame = stack.split("\n").find((line) => /@|\bat\s|:\d+:\d+/.test(line));
  return frame !== undefined && MASKED_URL.test(frame);
}

/**
 * A script that something on iOS injects into the page (an in-app browser or a translation helper;
 * it also POSTs to an `/element/log` we do not have) reports its frames as the page document itself,
 * not as a script file. Its two mutually recursive functions overflow the stack, and in the same
 * visits it throws a bare `Error: Na`. Seen 2026-10-26 to 2026-11-19 on iOS Safari, mostly with the
 * page machine-translated: the frames sat at the same line and column (234:418, 234:70, 196:68) on
 * search and job pages across releases, positions that do not exist in our HTML, and every click
 * near the bursts counted as an error click. Only overflows whose every frame is a document (none in
 * a .js file) are dropped, so one from our own bundles still reports.
 */
const SCRIPT_FILE_FRAME = /\.(m?js|cjs)(\?[^:\s]*)?:\d+(:\d+)?\)?\s*$/i;
function everyFrameIsDocument(stack: string): boolean {
  const frames = stack.split("\n").map((line) => line.trim()).filter((line) => /https?:\/\/\S+:\d+:\d+/.test(line));
  return frames.length > 0 && frames.every((line) => !SCRIPT_FILE_FRAME.test(line));
}
function isInjectedDocumentScriptError(report: { name: string; message: string; stack?: string }): boolean {
  if (report.name === "Error" && report.message === "Na") return true;
  return report.name === "RangeError" && /^Maximum call stack size exceeded\.?$/i.test(report.message) && !!report.stack && everyFrameIsDocument(report.stack);
}

type FilterInput = Pick<ErrorReport, "name" | "message" | "kind"> & { stack?: string; tags?: Record<string, unknown> };

/** True when the report is expected, environmental or duplicated and should be discarded. */
export function shouldDropErrorReport(report: FilterInput): boolean {
  const { name, message } = report;

  // The shared noisy-substring list takes an exception/message event shape; build it.
  const event =
    report.kind === "message"
      ? { message }
      : { message, exception: { values: [{ type: name, value: message }] } };
  if (shouldDropNoisyEvent(event)) return true;

  for (const pattern of ERROR_IGNORE_PATTERNS) {
    if (pattern.test(message) || pattern.test(`${name}: ${message}`)) return true;
  }

  // Browser extensions: the message or the stack points at extension code.
  if (EXTENSION_URL.test(message) || (report.stack && EXTENSION_URL.test(report.stack))) return true;
  if (report.stack && topFrameIsMasked(report.stack)) return true;
  if (isInjectedDocumentScriptError(report)) return true;

  // A job that is no longer active, or a 404/410 for one, is an expected outcome.
  if (message.includes("Job inactive")) return true;
  const tags = report.tags ?? {};
  if (tags.errorType === "job-inactive") return true;
  const status = String(tags.status ?? "");
  if (status === "404" || status === "410") return true;
  if ((message.includes("404") || message.includes("410")) && (message.includes("Job") || message.includes("jobId") || tags.component === "job-data")) {
    return true;
  }

  return false;
}
