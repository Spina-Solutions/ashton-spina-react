import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ enqueueMock: vi.fn(async (_report: unknown) => "queued") }));
vi.mock("../../server/errors/enqueue-error-report", () => ({ enqueueErrorReport: hoisted.enqueueMock }));

import { ingestServerError, isServerIngestEnabled, resetServerIngestForTests } from "../../server/errors/ingest-server-error";

const ENV_KEYS = ["DISABLE_ERROR_REPORTING"] as const;

beforeEach(() => {
  hoisted.enqueueMock.mockClear();
  resetServerIngestForTests();
  for (const key of ENV_KEYS) delete process.env[key];
});
afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe("isServerIngestEnabled", () => {
  it("is on unless DISABLE_ERROR_REPORTING=1 (only the RequestHandler has the queue)", () => {
    expect(isServerIngestEnabled()).toBe(true);
    process.env.DISABLE_ERROR_REPORTING = "1";
    expect(isServerIngestEnabled()).toBe(false);
  });
});

describe("ingestServerError", () => {
  it("queues an Error with name, message and stack, marked as a server report", async () => {
    const err = new RangeError("bad range");
    await ingestServerError({ error: err, kind: "error", tags: { route: "GET /x" } });
    const queued = hoisted.enqueueMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(queued).toMatchObject({ kind: "error", name: "RangeError", message: "bad range", origin: "server", source: "server", tags: { route: "GET /x" } });
    expect(String(queued.stack)).toContain("RangeError");
  });

  it("queues a message", async () => {
    await ingestServerError({ kind: "message", message: "Typesense degraded", level: "warning" });
    expect(hoisted.enqueueMock.mock.calls[0]![0]).toMatchObject({ kind: "message", level: "warning", message: "Typesense degraded" });
  });

  it("skips filtered noise and a disabled process", async () => {
    await ingestServerError({ error: new Error("fetch failed"), kind: "error" });
    process.env.DISABLE_ERROR_REPORTING = "1";
    await ingestServerError({ error: new Error("real problem"), kind: "error" });
    expect(hoisted.enqueueMock).not.toHaveBeenCalled();
  });

  it("caps reports at 30 a minute per container", async () => {
    for (let i = 0; i < 40; i += 1) await ingestServerError({ error: new Error(`e${i}`), kind: "error" }, () => 1_000);
    expect(hoisted.enqueueMock).toHaveBeenCalledTimes(30);
    await ingestServerError({ error: new Error("later"), kind: "error" }, () => 62_000);
    expect(hoisted.enqueueMock).toHaveBeenCalledTimes(31);
  });

  it("never rejects, even when the queue throws", async () => {
    hoisted.enqueueMock.mockRejectedValueOnce(new Error("sqs down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(ingestServerError({ error: new Error("x"), kind: "error" })).resolves.toBeUndefined();
  });
});
