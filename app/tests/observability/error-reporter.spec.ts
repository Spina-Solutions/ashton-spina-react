// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  isClientAnalyticsAllowedMock: vi.fn(() => true),
  trackableMock: vi.fn(() => true),
  getOrCreateSessionIdMock: vi.fn(() => "11111111-2222-4333-8444-555555555555"),
}));

vi.mock("../../utils/consent/consent", () => ({ isClientAnalyticsAllowed: hoisted.isClientAnalyticsAllowedMock, trackableEnvironment: hoisted.trackableMock }));
vi.mock("../../utils/analytics/ids", () => ({ getOrCreateSessionId: hoisted.getOrCreateSessionIdMock }));
import {
  ERROR_REPORTED_EVENT,
  MAX_REPORTS_PER_PAGE,
  addErrorBreadcrumb,
  fingerprintCandidate,
  installGlobalErrorHandlers,
  registerServerErrorSink,
  reportError,
  reportMessage,
  resetErrorReporterForTests,
} from "../../utils/errors/error-reporter";

let beacons: { url: string; body: Record<string, unknown> }[];

class CapturingBlob {
  text: string;
  constructor(parts: string[]) {
    this.text = parts.join("");
  }
}

beforeEach(() => {
  resetErrorReporterForTests();
  hoisted.isClientAnalyticsAllowedMock.mockReturnValue(true);
  hoisted.trackableMock.mockReturnValue(true);
  hoisted.getOrCreateSessionIdMock.mockClear();
  beacons = [];
  vi.stubGlobal("Blob", CapturingBlob);
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: vi.fn((url: string, blob: CapturingBlob) => {
      beacons.push({ url, body: JSON.parse(blob.text) });
      return true;
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reportError", () => {
  it("beacons a report to /api/client-error with the error's name, message and stack", () => {
    const err = new TypeError("x is not a function");
    reportError(err, { tags: { component: "job-data" } });
    expect(beacons).toHaveLength(1);
    expect(beacons[0]!.url).toBe("/api/client-error");
    expect(beacons[0]!.body).toMatchObject({ kind: "error", name: "TypeError", message: "x is not a function", tags: { component: "job-data" } });
    expect(typeof beacons[0]!.body.stack).toBe("string");
  });

  it("carries no user id, email or cookie data, and drops extra context", () => {
    reportError(new Error("boom"), { tags: { a: "b" }, extra: { email: "a@b.fi" }, user: { id: "1", email: "a@b.fi" } });
    const body = beacons[0]!.body;
    expect(JSON.stringify(body)).not.toContain("a@b.fi");
    expect(body).not.toHaveProperty("user");
    expect(body).not.toHaveProperty("extra");
    expect(body).not.toHaveProperty("userId");
  });

  it("sends React's component stack when one is given, and none otherwise", () => {
    const componentStack = "\n    at HitCard (https://www.ashtonspina.com/assets/chunks/chunk-a.js:1:200)\n    at div";
    reportError(new Error("Minified React error #418"), { componentStack });
    reportError(new Error("plain"));
    expect(beacons[0]!.body.componentStack).toBe(componentStack);
    expect(beacons[1]!.body).not.toHaveProperty("componentStack");
  });

  it("attaches the session id when analytics consent allows the report", () => {
    reportError(new Error("with consent"));
    expect(beacons[0]!.body.sessionId).toBe("11111111-2222-4333-8444-555555555555");
  });

  it("without analytics consent still sends, but with no session id (ashtonspina differs from jobcrawls here)", () => {
    hoisted.isClientAnalyticsAllowedMock.mockReturnValue(false);
    reportError(new Error("no consent"));
    expect(beacons).toHaveLength(1);
    expect(beacons[0]!.body.sessionId).toBeUndefined();
    expect(hoisted.getOrCreateSessionIdMock).not.toHaveBeenCalled();
  });

  it("off the production host sends nothing, but still dispatches as:error-reported", () => {
    hoisted.trackableMock.mockReturnValue(false);
    const seen: unknown[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(ERROR_REPORTED_EVENT, listener);
    reportError(new Error("local"));
    reportMessage("also local");
    window.removeEventListener(ERROR_REPORTED_EVENT, listener);
    expect(beacons).toHaveLength(0);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ name: "Error", message: "local" });
  });

  it("context.force sends even off the production host", () => {
    hoisted.trackableMock.mockReturnValue(false);
    hoisted.isClientAnalyticsAllowedMock.mockReturnValue(false);
    reportError(new Error("forced"), { force: true });
    expect(beacons).toHaveLength(1);
    expect(beacons[0]!.body.sessionId).toBeUndefined();
  });

  it("sends one report per fingerprint candidate", () => {
    const make = (message: string) => new Error(message);
    reportError(make("same"));
    reportError(make("same"));
    reportError(make("different"));
    expect(beacons.map((b) => b.body.message)).toEqual(["same", "different"]);
  });

  it(`stops after ${MAX_REPORTS_PER_PAGE} reports per page load`, () => {
    for (let i = 0; i < 25; i += 1) reportError(new Error(`error ${i}`));
    expect(beacons).toHaveLength(MAX_REPORTS_PER_PAGE);
  });

  it("does not send filtered noise", () => {
    reportError(new Error("Failed to fetch dynamically imported module: x"));
    reportError(new Error("Job inactive"));
    expect(beacons).toHaveLength(0);
  });

  it("falls back to fetch with keepalive when sendBeacon declines", () => {
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: vi.fn(() => false) });
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", fetchMock);
    reportError(new Error("beacon refused"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/client-error");
    expect(init).toMatchObject({ method: "POST", keepalive: true });
  });

  it("never throws, even for odd inputs", () => {
    expect(() => reportError(undefined)).not.toThrow();
    expect(() => reportError({ weird: true })).not.toThrow();
    expect(() => reportError(Object.create(null))).not.toThrow();
  });

  it("uses the page path without query or hash", () => {
    window.history.pushState({}, "", "/fi/jobs?q=secret#frag");
    reportError(new Error("path check"));
    expect(beacons[0]!.body.path).toBe("/fi/jobs");
  });
});

describe("reportMessage", () => {
  it("sends a message report with its level", () => {
    reportMessage("Mapbox warning", { level: "warning" });
    expect(beacons[0]!.body).toMatchObject({ kind: "message", level: "warning", message: "Mapbox warning" });
  });
  it("accepts a bare severity string as the context", () => {
    reportMessage("bare level", "error");
    expect(beacons[0]!.body.level).toBe("error");
  });
});

describe("breadcrumbs", () => {
  it("keeps a 30 entry ring buffer, oldest first", () => {
    for (let i = 0; i < 45; i += 1) addErrorBreadcrumb({ category: "test", message: `crumb ${i}` });
    reportError(new Error("with crumbs"));
    const crumbs = beacons[0]!.body.breadcrumbs as { message: string }[];
    expect(crumbs).toHaveLength(30);
    expect(crumbs[0]!.message).toBe("crumb 15");
    expect(crumbs[29]!.message).toBe("crumb 44");
  });
});

describe("installGlobalErrorHandlers", () => {
  it("reports window errors and unhandled rejections, and leaves window.onerror alone", () => {
    const otherHandler = vi.fn();
    window.onerror = otherHandler;
    installGlobalErrorHandlers();
    expect(window.onerror).toBe(otherHandler);

    window.dispatchEvent(new ErrorEvent("error", { error: new RangeError("out of range"), message: "out of range" }));
    const rejection = new Event("unhandledrejection") as Event & { reason: unknown };
    rejection.reason = new Error("promise failed");
    window.dispatchEvent(rejection);

    expect(beacons.map((b) => b.body.message)).toEqual(["out of range", "promise failed"]);
    window.onerror = null;
  });

  it("describes non-Error rejection reasons instead of a generic title", () => {
    installGlobalErrorHandlers();
    const reject = (reason: unknown) => {
      const e = new Event("unhandledrejection") as Event & { reason: unknown };
      e.reason = reason;
      window.dispatchEvent(e);
    };
    reject(undefined);
    reject(new Event("error"));
    reject({ code: 7 });
    expect(beacons.map((b) => b.body.message)).toEqual([
      "Unhandled promise rejection (reason: undefined)",
      'Unhandled promise rejection with Event of type "error"',
      'Unhandled promise rejection with Object {code}',
    ]);
  });
});

describe("server sink", () => {
  it("forwards to a registered sink when there is no window", () => {
    const sink = vi.fn();
    registerServerErrorSink(sink);
    const realWindow = globalThis.window;
    // @ts-expect-error simulate the server
    delete globalThis.window;
    try {
      reportError(new Error("server side"));
    } finally {
      globalThis.window = realWindow;
    }
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
  });
});

describe("fingerprintCandidate", () => {
  it("joins name, message and the first stack frame", () => {
    expect(fingerprintCandidate("Error", "m", "Error: m\n    at f (https://x/a.js:1:2)\n    at g (https://x/b.js:3:4)")).toBe("Error|m|at f (https://x/a.js:1:2)");
  });
});
