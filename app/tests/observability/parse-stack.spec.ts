import { describe, expect, it } from "vitest";
import { parseStack } from "../../server/errors/parse-stack";

describe("parseStack", () => {
  it("parses V8 frames, named and anonymous", () => {
    const frames = parseStack(`Error: boom
    at renderJob (https://www.jobcrawls.com/assets/a.js:10:20)
    at https://www.jobcrawls.com/assets/b.js:3:4
    at async Promise.all (index 0)`);
    expect(frames).toEqual([
      { fn: "renderJob", file: "https://www.jobcrawls.com/assets/a.js", line: 10, column: 20, inApp: true },
      { fn: undefined, file: "https://www.jobcrawls.com/assets/b.js", line: 3, column: 4, inApp: true },
    ]);
  });

  it("parses Firefox and Safari frames", () => {
    const frames = parseStack("renderJob@https://www.jobcrawls.com/assets/a.js:10:20\n@https://www.jobcrawls.com/assets/b.js:3:4");
    expect(frames.map((f) => [f.fn, f.file, f.line, f.column])).toEqual([
      ["renderJob", "https://www.jobcrawls.com/assets/a.js", 10, 20],
      [undefined, "https://www.jobcrawls.com/assets/b.js", 3, 4],
    ]);
  });

  it("marks dependencies, node internals and extensions as not in-app", () => {
    const frames = parseStack(`Error: x
    at a (https://x/node_modules/react/index.js:1:1)
    at b (node:internal/process/task_queues:95:5)
    at c (chrome-extension://abc/content.js:1:1)
    at d (https://x/assets/d.js:1:1)`);
    expect(frames.map((f) => f.inApp)).toEqual([false, false, false, true]);
  });

  it("returns nothing for an empty or missing stack and caps the frame count", () => {
    expect(parseStack(undefined)).toEqual([]);
    expect(parseStack("")).toEqual([]);
    const long = Array.from({ length: 200 }, (_, i) => `    at f${i} (https://x/a.js:${i + 1}:1)`).join("\n");
    expect(parseStack(long)).toHaveLength(50);
  });
});
