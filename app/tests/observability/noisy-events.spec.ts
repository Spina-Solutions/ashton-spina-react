import { describe, expect, it } from "vitest";
import { isNoisyConsoleMessage, shouldDropNoisyEvent } from "../../utils/errors/noisy-events";

describe("isNoisyConsoleMessage", () => {
  it("returns false for empty and unrelated messages", () => {
    expect(isNoisyConsoleMessage("")).toBe(false);
    expect(isNoisyConsoleMessage("Real regression in checkout")).toBe(false);
  });

  it("matches dynamic import / chunk failures", () => {
    expect(
      isNoisyConsoleMessage(
        "TypeError: Failed to fetch dynamically imported module: https://www.jobcrawls.com/assets/chunks/chunk-X.js"
      )
    ).toBe(true);
    expect(isNoisyConsoleMessage("Importing a module script failed")).toBe(true);
    expect(isNoisyConsoleMessage("error loading dynamically imported module")).toBe(true);
    expect(isNoisyConsoleMessage("Loading chunk 12 failed")).toBe(true);
    expect(isNoisyConsoleMessage("Loading CSS chunk 3 failed")).toBe(true);
  });

  it("matches ErrorBoundary and LayoutContent diagnostics", () => {
    expect(isNoisyConsoleMessage("[ErrorBoundary] Caught error: foo")).toBe(true);
    expect(
      isNoisyConsoleMessage(
        "⚠️ [LayoutContent] pageContext.data missing initialQuery/initialResults {\"hasData\":false}"
      )
    ).toBe(true);
  });

  it("matches rrweb's recording warning", () => {
    expect(isNoisyConsoleMessage("Couldn't record new node. Couldn't find mirror id for nextSibling: {}")).toBe(true);
  });

  it("matches user-state and algolia-proxy client noise", () => {
    expect(isNoisyConsoleMessage("[user-state] Failed to sync viewedJob#abc")).toBe(true);
    expect(isNoisyConsoleMessage("[user-state] Local state doesn't match expected applicationState")).toBe(
      true
    );
    expect(isNoisyConsoleMessage("[syncApplicationStateToBackend] Failed to sync applicationState:")).toBe(true);
    expect(isNoisyConsoleMessage('[algolia-proxy-client] Proxy rejected request {"httpStatus":502}')).toBe(true);
  });

  it("does not treat saved-job persist console noise as filtered (structured capture handles reporting)", () => {
    expect(isNoisyConsoleMessage("[user-state] Failed to persist saved job")).toBe(false);
  });

  it("filters browser extension URLs", () => {
    expect(isNoisyConsoleMessage("failed chrome-extension://abc/script.js")).toBe(true);
  });

  it("filters expected environment errors forwarded from console hooks", () => {
    expect(isNoisyConsoleMessage("[SearchProvider] Search error Unreachable hosts")).toBe(true);
    expect(isNoisyConsoleMessage("TypeError: Failed to fetch")).toBe(true);
    expect(
      isNoisyConsoleMessage(
        "Terrain and hillshade are disabled because of Canvas2D limitations when fingerprinting protection is enabled",
      ),
    ).toBe(true);
  });
});

describe("shouldDropNoisyEvent", () => {
  it("returns false for unrelated events", () => {
    expect(shouldDropNoisyEvent(null)).toBe(false);
    expect(shouldDropNoisyEvent(undefined)).toBe(false);
    expect(shouldDropNoisyEvent({ message: "Payment provider timeout" })).toBe(false);
    expect(shouldDropNoisyEvent({ message: "User state saved-job sync failed (persist)" })).toBe(false);
  });

  it("drops ChunkLoadError by type", () => {
    expect(
      shouldDropNoisyEvent({
        exception: { values: [{ type: "ChunkLoadError", value: "Loading chunk 9 failed." }] },
      })
    ).toBe(true);
  });

  it("drops by exception value and message fields", () => {
    expect(
      shouldDropNoisyEvent({
        exception: {
          values: [{ type: "TypeError", value: "Failed to fetch dynamically imported module: https://x/y.js" }],
        },
      })
    ).toBe(true);
    expect(
      shouldDropNoisyEvent({
        message: "[user-state] Failed to sync savedJob#x {}",
      })
    ).toBe(true);
  });

  it("drops logentry-formatted captureMessage payloads", () => {
    expect(
      shouldDropNoisyEvent({
        logentry: { formatted: "⚠️ [LayoutContent] pageContext.data missing initialQuery/initialResults" },
      })
    ).toBe(true);
  });

  it("drops expected environment fetch and Algolia errors", () => {
    expect(
      shouldDropNoisyEvent({
        exception: { values: [{ type: "TypeError", value: "Failed to fetch" }] },
      }),
    ).toBe(true);
    expect(
      shouldDropNoisyEvent({
        message: "Unreachable hosts - your application id may be incorrect.",
      }),
    ).toBe(true);
  });
});
