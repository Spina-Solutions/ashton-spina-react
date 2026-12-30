import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearSourceMapCacheForTests, sourceMapKey, symbolicateFrames } from "../../server/errors/symbolicate";
import type { StackFrameRecord } from "../../server/errors/types";

// Generated line 1 maps to source line 1, generated line 2 to source line 2, both at column 0.
const MAP = JSON.stringify({
  version: 3,
  file: "job.js",
  sources: ["../../../src/pages/job/render.ts"],
  names: [],
  sourcesContent: ["const a = 1;\nconst job = undefined;\njob.id;\nconst z = 3;"],
  mappings: "AAAA;AACA",
});

const frame = (line: number, file = "https://www.jobcrawls.com/assets/chunks/job-Ab12Cd34.js"): StackFrameRecord => ({ fn: "n", file, line, column: 1, inApp: true });
const RELEASE = "a".repeat(40);

beforeEach(() => clearSourceMapCacheForTests());

describe("sourceMapKey", () => {
  it("maps a frame URL to the release's map key", () => {
    expect(sourceMapKey(RELEASE, "https://www.jobcrawls.com/assets/chunks/x.js?v=1")).toBe(`sourcemaps/${RELEASE}/assets/chunks/x.js.map`);
  });
  it("refuses unsafe releases and path traversal", () => {
    expect(sourceMapKey("../etc", "/assets/x.js")).toBeNull();
    expect(sourceMapKey(RELEASE, "/assets/../../secret.js")).toBeNull();
    expect(sourceMapKey(RELEASE, "node:internal/x")).toBeNull();
  });
});

describe("symbolicateFrames", () => {
  it("maps frames to original source with surrounding lines", async () => {
    const fetchMap = vi.fn(async () => MAP);
    const result = await symbolicateFrames([frame(2)], RELEASE, { fetchMap });
    expect(result.symbolicated).toBe(true);
    expect(fetchMap).toHaveBeenCalledWith(`sourcemaps/${RELEASE}/assets/chunks/job-Ab12Cd34.js.map`);
    const f = result.frames[0]!;
    expect(f).toMatchObject({ file: "src/pages/job/render.ts", line: 2, inApp: true });
    expect(f.context).toEqual({ pre: ["const a = 1;"], line: "const job = undefined;", post: ["job.id;", "const z = 3;"] });
  });

  it("caches parsed maps for the container", async () => {
    const fetchMap = vi.fn(async () => MAP);
    await symbolicateFrames([frame(1)], RELEASE, { fetchMap });
    await symbolicateFrames([frame(2)], RELEASE, { fetchMap });
    expect(fetchMap).toHaveBeenCalledTimes(1);
  });

  it("leaves frames untouched and reports symbolicated false when the map is missing", async () => {
    const fetchMap = vi.fn(async () => null);
    const frames = [frame(1)];
    const result = await symbolicateFrames(frames, RELEASE, { fetchMap });
    expect(result).toEqual({ frames, symbolicated: false });
    // A missing map is remembered briefly, so a burst does not hit S3 once per event.
    await symbolicateFrames(frames, RELEASE, { fetchMap });
    expect(fetchMap).toHaveBeenCalledTimes(1);
  });

  it("is a no-op without a release", async () => {
    const fetchMap = vi.fn();
    const result = await symbolicateFrames([frame(1)], undefined, { fetchMap });
    expect(result.symbolicated).toBe(false);
    expect(fetchMap).not.toHaveBeenCalled();
  });

  it("survives a corrupt map", async () => {
    const result = await symbolicateFrames([frame(1)], RELEASE, { fetchMap: async () => "{not json" });
    expect(result.symbolicated).toBe(false);
  });

  it("marks files from node_modules as not in-app after mapping", async () => {
    const vendorMap = JSON.stringify({ version: 3, sources: ["../../node_modules/react/index.js"], names: [], mappings: "AAAA" });
    const result = await symbolicateFrames([frame(1)], RELEASE, { fetchMap: async () => vendorMap });
    expect(result.frames[0]!.inApp).toBe(false);
  });
});
