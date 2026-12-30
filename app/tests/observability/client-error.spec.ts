import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const hoisted = vi.hoisted(() => ({ enqueueMock: vi.fn(async (_report: unknown) => "queued") }));
vi.mock("../../server/errors/enqueue-error-report", () => ({ enqueueErrorReport: hoisted.enqueueMock }));

import { clientErrorRouter, resetClientErrorRateLimitsForTests, takeToken } from "../../server/errors/client-error-route";

const app = new Hono().route("/api/client-error", clientErrorRouter);

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

function post(body: unknown, headers: Record<string, string> = {}) {
  return app.request("/api/client-error", {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": CHROME, "x-forwarded-for": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const valid = { kind: "error", name: "TypeError", message: "x is undefined", stack: "TypeError: x\n    at f (https://www.ashtonspina.com/a.js:1:1)", path: "/travel?q=1#h", release: "a".repeat(40) };

beforeEach(() => {
  resetClientErrorRateLimitsForTests();
  hoisted.enqueueMock.mockClear();
});

describe("POST /api/client-error", () => {
  it("accepts a valid report: 204, validated, stamped with device and template, no query in the path", async () => {
    const res = await post(valid);
    expect(res.status).toBe(204);
    expect(hoisted.enqueueMock).toHaveBeenCalledTimes(1);
    const queued = hoisted.enqueueMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(queued).toMatchObject({
      name: "TypeError",
      path: "/travel",
      pageTemplate: "travel",
      origin: "browser",
      browser: "Chrome",
      deviceFormFactor: "desktop",
    });
    expect(queued.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof queued.receivedAt).toBe("string");
  });

  it("accepts text/plain bodies, as sendBeacon may send", async () => {
    expect((await post(JSON.stringify(valid), { "content-type": "text/plain;charset=UTF-8" })).status).toBe(204);
    expect(hoisted.enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("marks static-page reports", async () => {
    await post({ ...valid, source: "static" });
    expect((hoisted.enqueueMock.mock.calls[0]![0] as { origin: string }).origin).toBe("static");
  });

  it("rejects malformed JSON and non-object bodies with 400", async () => {
    expect((await post("{not json")).status).toBe(400);
    expect((await post("[]")).status).toBe(400);
    expect(hoisted.enqueueMock).not.toHaveBeenCalled();
  });

  it("rejects bodies over 32 KB with 413, by header and by actual size", async () => {
    const big = JSON.stringify({ ...valid, message: "x".repeat(40_000) });
    expect((await post(big)).status).toBe(413);
    expect((await post(JSON.stringify(valid), { "content-length": "99999" })).status).toBe(413);
    expect(hoisted.enqueueMock).not.toHaveBeenCalled();
  });

  it("answers 204 but does not queue filtered noise", async () => {
    expect((await post({ ...valid, message: "Failed to fetch dynamically imported module: x" })).status).toBe(204);
    expect(hoisted.enqueueMock).not.toHaveBeenCalled();
  });

  it("answers 204 but does not queue crawler traffic", async () => {
    expect((await post(valid, { "user-agent": GOOGLEBOT })).status).toBe(204);
    expect(hoisted.enqueueMock).not.toHaveBeenCalled();
  });

  it("rate limits per IP with a token bucket and Retry-After", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i += 1) statuses.push((await post(valid)).status);
    expect(statuses.filter((s) => s === 204)).toHaveLength(20);
    const limited = await post(valid);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another visitor is unaffected.
    expect((await post(valid, { "x-forwarded-for": "198.51.100.9" })).status).toBe(204);
  });

  it("keeps the report but drops its session id when the consent cookie says no", async () => {
    const sessionId = "11111111-2222-4333-8444-555555555555";
    const cookie = (analytics: boolean) =>
      `as_consent=${encodeURIComponent(JSON.stringify({ v: 1, id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", analytics, updatedAt: "2026-12-01T00:00:00.000Z", p: "2026-12-01" }))}`;
    await post({ ...valid, sessionId }, { cookie: cookie(false) });
    await post({ ...valid, sessionId, message: "second" }, { cookie: cookie(true) });
    await post({ ...valid, sessionId, message: "third" }); // no cookie proves nothing
    const ids = hoisted.enqueueMock.mock.calls.map((c) => (c[0] as { sessionId?: string }).sessionId);
    expect(ids).toEqual([undefined, sessionId, sessionId]);
  });

  it("sets no cookies", async () => {
    const res = await post(valid);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("takeToken", () => {
  it("refills over time", () => {
    for (let i = 0; i < 20; i += 1) expect(takeToken("ip", 1_000).allowed).toBe(true);
    expect(takeToken("ip", 1_000).allowed).toBe(false);
    expect(takeToken("ip", 1_000 + 7_000).allowed).toBe(true);
  });
});
