import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ processMock: vi.fn() }));
vi.mock("../../server/errors/process-error-report", () => ({ processErrorReport: hoisted.processMock }));

import { handler, parseQueuedReport } from "../../lambda/errorProcessor";
import { formatErrorDigest } from "../../lambda/errorDailyDigest";

const record = (messageId: string, body: string) => ({ messageId, body }) as never;
const call = (records: unknown[]) => (handler as any)({ Records: records }, {} as never, () => {}) as Promise<{ batchItemFailures: { itemIdentifier: string }[] }>;

beforeEach(() => {
  hoisted.processMock.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("parseQueuedReport", () => {
  it("rebuilds a trusted report and keeps the route's stamps", () => {
    const r = parseQueuedReport(JSON.stringify({ name: "E", message: "m", eventId: "e1", receivedAt: "2026-10-21T10:00:00.000Z", origin: "static", browser: "Chrome", pageTemplate: "job", path: "/x?y=1" }));
    expect(r).toMatchObject({ eventId: "e1", origin: "static", browser: "Chrome", pageTemplate: "job", path: "/x" });
  });
  it("returns null for junk", () => {
    expect(parseQueuedReport("nope")).toBeNull();
    expect(parseQueuedReport("[]")).toBeNull();
  });
});

describe("handler", () => {
  it("acks unparseable messages and reports only failed storage as batch failures", async () => {
    hoisted.processMock.mockResolvedValueOnce({ status: "processed", alerts: [] }).mockRejectedValueOnce(new Error("dynamo throttled"));
    const ok = JSON.stringify({ name: "E", message: "one" });
    const res = await call([record("m1", ok), record("m2", "garbage"), record("m3", JSON.stringify({ name: "E", message: "two" }))]);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: "m3" }]);
    expect(hoisted.processMock).toHaveBeenCalledTimes(2);
  });
});

describe("formatErrorDigest", () => {
  it("is null when there is nothing to report", () => {
    expect(formatErrorDigest({ newGroups: [], regressedGroups: [], top: [] })).toBeNull();
  });
  it("lists new, regressed and busiest groups with links and no stack", () => {
    const row = { groupId: "0123456789abcdef", title: "TypeError: x", culprit: "job / job.js", events: 4 } as never;
    const text = formatErrorDigest({ newGroups: [row], regressedGroups: [row], top: [{ ...(row as object), events24h: 9 } as never] })!;
    expect(text).toContain("New groups");
    expect(text).toContain("Regressed");
    expect(text).toContain("Busiest groups");
    expect(text).toContain("(9 events)");
    expect(text).toContain("get_error_group 0123456789abcdef");
  });
});
