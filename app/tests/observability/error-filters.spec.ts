import { describe, expect, it } from "vitest";
import { shouldDropErrorReport } from "../../utils/errors/error-filters";

const base = { kind: "error" as const, name: "Error", message: "boom" };

describe("shouldDropErrorReport", () => {
  it("keeps an ordinary application error", () => {
    expect(shouldDropErrorReport({ ...base, message: "Cannot read properties of undefined (reading 'x')" })).toBe(false);
  });

  it.each([
    "Failed to fetch dynamically imported module: https://x/assets/a.js",
    "Loading chunk 12 failed.",
    "Importing a module script failed.",
    "Failed to fetch",
    "fetch failed",
    "Load failed",
    "Unreachable hosts - your application id may be incorrect",
    "Terrain and hillshade are disabled because the DEM source is not available",
    "Script error.",
  ])("drops the ignoreErrors pattern %s", (message) => {
    expect(shouldDropErrorReport({ ...base, message })).toBe(true);
  });

  it.each([
    ["AbortError", "Transition was skipped. skipTransition() called"],
    ["AbortError", "Skipping view transition because skipTransition() was called."],
    ["InvalidStateError", "Transition was aborted because of invalid state. ViewTransition opt-in disabled"],
    ["Error", "ResizeObserver loop completed with undelivered notifications."],
    ["Error", "Failed to initialize WebGL."],
    ["Error", "UBO size 16384 exceeds device limit 0"],
    ["TypeError", "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')"],
    ["TypeError", "undefined is not an object (evaluating 'contentScriptData.init_ts')"],
    ["Error", "Invalid call to runtime.sendMessage(). Tab not found."],
    ["TypeError", "undefined is not an object (evaluating 'window.__firefox__.reader')"],
    ["ReferenceError", "Can't find variable: __firefox__"],
  ])("drops browser and extension noise %s: %s", (name, message) => {
    expect(shouldDropErrorReport({ ...base, name, message })).toBe(true);
  });

  it("keeps an AbortError that is not a view transition", () => {
    expect(shouldDropErrorReport({ ...base, name: "AbortError", message: "The user aborted a request." })).toBe(false);
  });

  it("drops what the shared noisy list drops (ErrorBoundary console lines, user-state sync)", () => {
    expect(shouldDropErrorReport({ kind: "message", name: "Message", message: "[ErrorBoundary] caught" })).toBe(true);
    expect(shouldDropErrorReport({ kind: "message", name: "Message", message: "[user-state] Failed to sync entry" })).toBe(true);
  });

  it("drops ChunkLoadError by name", () => {
    expect(shouldDropErrorReport({ ...base, name: "ChunkLoadError", message: "anything" })).toBe(true);
  });

  it("drops browser-extension errors by message or stack", () => {
    expect(shouldDropErrorReport({ ...base, message: "x at chrome-extension://abc/content.js" })).toBe(true);
    expect(shouldDropErrorReport({ ...base, stack: "Error: x\n    at f (moz-extension://abc/inject.js:1:1)" })).toBe(true);
  });

  it("drops errors thrown by a Safari extension (masked top frame) but not ours that merely pass through one", () => {
    const message = "undefined is not an object (evaluating 'response.showSearchResults')";
    expect(shouldDropErrorReport({ ...base, name: "TypeError", message, stack: "@webkit-masked-url://hidden/:34:33" })).toBe(true);
    expect(
      shouldDropErrorReport({
        ...base,
        stack: "render@https://www.jobcrawls.com/assets/entries/job.js:1:200\n@webkit-masked-url://hidden/:34:33",
      }),
    ).toBe(false);
  });

  describe("injected iOS script reported as the page document", () => {
    const overflow = { ...base, name: "RangeError", message: "Maximum call stack size exceeded." };
    const page = "https://www.jobcrawls.com/fi/tyopaikat";
    const injected = [`${page}:191:371`, `@${page}:196:68`, `@${page}:193:249`, `Gk@${page}:234:392`, `Ek@${page}:234:70`, `Gk@${page}:234:418`].join("\n");

    it("drops a stack overflow whose every frame is the document (Safari format)", () => {
      expect(shouldDropErrorReport({ ...overflow, stack: injected })).toBe(true);
    });

    it("drops the same in Chrome's stack format", () => {
      expect(shouldDropErrorReport({ ...overflow, stack: `RangeError: Maximum call stack size exceeded\n    at Gk (${page}:234:418)\n    at Ek (${page}:234:70)` })).toBe(true);
    });

    it("keeps a stack overflow with a frame in one of our bundles", () => {
      const stack = `${injected}\nrender@https://www.jobcrawls.com/assets/chunks/chunk-Ab12.js:1:200`;
      expect(shouldDropErrorReport({ ...overflow, stack })).toBe(false);
      expect(shouldDropErrorReport({ ...overflow, stack: "    at walk (https://www.jobcrawls.com/assets/entries/job.mjs?v=2:3:9)" })).toBe(false);
    });

    it("keeps a stack overflow with no stack to judge by", () => {
      expect(shouldDropErrorReport(overflow)).toBe(false);
    });

    it("drops the bare Error: Na the same script throws, but not a longer message", () => {
      expect(shouldDropErrorReport({ ...base, message: "Na" })).toBe(true);
      expect(shouldDropErrorReport({ ...base, message: "NaN is not a valid salary" })).toBe(false);
    });
  });

  it("drops expected job outcomes", () => {
    expect(shouldDropErrorReport({ ...base, message: "Job inactive: 123" })).toBe(true);
    expect(shouldDropErrorReport({ ...base, tags: { errorType: "job-inactive" } })).toBe(true);
    expect(shouldDropErrorReport({ ...base, tags: { status: "404" } })).toBe(true);
    expect(shouldDropErrorReport({ ...base, tags: { status: 410 as unknown as string } })).toBe(true);
    expect(shouldDropErrorReport({ ...base, message: "Job 404 for jobId abc" })).toBe(true);
  });

  it("keeps a 404 that is not about a job", () => {
    expect(shouldDropErrorReport({ ...base, message: "GET /api/companies returned 404" })).toBe(false);
  });
});
