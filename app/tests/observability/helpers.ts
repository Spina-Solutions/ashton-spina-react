import type { QueuedErrorReport } from "../../server/errors/types";

let counter = 0;

/** A queued report with sensible defaults; override what the test is about. */
export function makeReport(over: Partial<QueuedErrorReport> = {}): QueuedErrorReport {
  counter += 1;
  return {
    kind: "error",
    level: "error",
    name: "TypeError",
    message: "Cannot read properties of undefined (reading 'id')",
    stack: "TypeError: x\n    at renderJob (https://www.jobcrawls.com/assets/chunks/job-Ab12Cd34.js:10:20)",
    path: "/fi/job/abc",
    source: "app",
    tags: {},
    breadcrumbs: [],
    eventId: `event-${counter}`,
    receivedAt: "2026-10-21T10:00:00.000Z",
    origin: "browser",
    browser: "Chrome",
    platform: "macOS",
    deviceFormFactor: "desktop",
    pageTemplate: "job",
    ...over,
  };
}
