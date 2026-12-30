import { describe, expect, it } from "vitest";
import { fingerprintError, normaliseFrameFile, normaliseMessage } from "../../server/errors/fingerprint";
import { parseStack } from "../../server/errors/parse-stack";

describe("normaliseMessage", () => {
  it("replaces numbers, ids, urls and quoted values with placeholders", () => {
    expect(normaliseMessage("Job 12345 not found at https://www.jobcrawls.com/job/abc?x=1")).toBe("Job <n> not found at <url>");
    expect(normaliseMessage("Unexpected token 'a1b2c3d4e5f6a7b8' in 3 items")).toBe("Unexpected token <str> in <n> items");
    expect(normaliseMessage('Cannot read "name" of undefined')).toBe("Cannot read <str> of undefined");
    expect(normaliseMessage("Request 9f1c1c2e-7a3b-4c9d-8e1f-0a1b2c3d4e5f failed")).toBe("Request <uuid> failed");
    expect(normaliseMessage("No document yXcsiYrB9 found")).toBe("No document <id> found");
  });

  it("does not treat an apostrophe in a word as a quote", () => {
    expect(normaliseMessage("Can't read property 'x' of undefined")).toBe("Can't read property <str> of undefined");
  });

  it("collapses whitespace and caps the length", () => {
    expect(normaliseMessage("a   b\n c")).toBe("a b c");
    expect(normaliseMessage("x".repeat(1000))).toHaveLength(300);
  });
});

describe("normaliseFrameFile", () => {
  it("drops the origin, query and content hash", () => {
    expect(normaliseFrameFile("https://www.jobcrawls.com/assets/chunks/Page-Ab12Cd34.js?v=1")).toBe("assets/chunks/Page.js");
    expect(normaliseFrameFile("src/utils/format.ts")).toBe("src/utils/format.ts");
  });

  it("names every frame in a page document the same, whichever page it was", () => {
    expect(normaliseFrameFile("https://www.jobcrawls.com/en/job/3cnC3RFmt/N-Clean-Oy/service-supervisor-kokkola-finland-onsite")).toBe("<document>");
    expect(normaliseFrameFile("https://www.jobcrawls.com/fi/tyopaikat?search=hitsaaja")).toBe("<document>");
    expect(normaliseFrameFile("https://www.jobcrawls.com/")).toBe("<document>");
    expect(normaliseFrameFile("var/task/index.mjs")).toBe("var/task/index.mjs");
    expect(normaliseFrameFile("https://www.jobcrawls.com/assets/entries/job.mjs")).toBe("assets/entries/job.mjs");
  });
});

const stackA = `TypeError: Cannot read properties of undefined (reading 'id')
    at renderJob (https://www.jobcrawls.com/assets/chunks/job-Ab12Cd34.js:10:20)
    at Object.call (https://www.jobcrawls.com/assets/chunks/vendor-Zz99Yy88.js:1:2)
    at App (https://www.jobcrawls.com/assets/chunks/app-Qq11Ww22.js:5:6)`;
const stackB = stackA.replace(/Ab12Cd34/g, "Ee55Ff66").replace(":10:20", ":99:3");

describe("fingerprintError", () => {
  it("is stable across releases (hashes and line numbers) and across ids in the message", () => {
    const a = fingerprintError("TypeError", "Cannot read properties of undefined (reading 'id') for job 123", parseStack(stackA));
    const b = fingerprintError("TypeError", "Cannot read properties of undefined (reading 'id') for job 456", parseStack(stackB));
    expect(a.groupId).toBe(b.groupId);
    expect(a.groupId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("differs by error name, message shape and top frames", () => {
    const frames = parseStack(stackA);
    const base = fingerprintError("TypeError", "x is undefined", frames).groupId;
    expect(fingerprintError("RangeError", "x is undefined", frames).groupId).not.toBe(base);
    expect(fingerprintError("TypeError", "y is undefined", frames).groupId).not.toBe(base);
    expect(fingerprintError("TypeError", "x is undefined", parseStack(stackA.replace("renderJob", "renderCompany"))).groupId).not.toBe(base);
  });

  it("uses only the top three in-app frames and skips dependencies", () => {
    const withVendor = parseStack(
      "Error: x\n    at a (https://x/assets/a-AAAAAAAA.js:1:1)\n    at b (https://x/node_modules/react/index.js:1:1)\n    at c (https://x/assets/c-BBBBBBBB.js:1:1)\n    at d (https://x/assets/d-CCCCCCCC.js:1:1)\n    at e (https://x/assets/e-DDDDDDDD.js:1:1)",
    );
    const differsOnlyBelowThree = parseStack(
      "Error: x\n    at a (https://x/assets/a-AAAAAAAA.js:1:1)\n    at b (https://x/node_modules/vue/index.js:1:1)\n    at c (https://x/assets/c-BBBBBBBB.js:1:1)\n    at d (https://x/assets/d-CCCCCCCC.js:1:1)\n    at z (https://x/assets/z-EEEEEEEE.js:1:1)",
    );
    expect(fingerprintError("Error", "x", withVendor).groupId).toBe(fingerprintError("Error", "x", differsOnlyBelowThree).groupId);
  });

  it("names the culprit by file and function of the top in-app frame", () => {
    expect(fingerprintError("TypeError", "m", parseStack(stackA)).culpritFrame).toBe("assets/chunks/job.js in renderJob");
  });

  describe("one cause, one group", () => {
    const loop = (page: string, cutAt: number, depth: number, pair: [string, string] = ["Gk", "Ek"]) => {
      const inner = [`${page}:191:371`, `@${page}:196:68`, `@${page}:193:249`, `@${page}:196:39`, `@${page}:203:358`].slice(cutAt);
      const cycle = Array.from({ length: depth }, (_, i) => (i % 2 === 0 ? `${pair[0]}@${page}:234:418` : `${pair[1]}@${page}:234:70`));
      return parseStack([...inner, ...cycle].join("\n"));
    };
    const overflow = "Maximum call stack size exceeded.";

    it("groups an inline-script error the same on every page", () => {
      const stack = (page: string) => parseStack(`render@${page}:12:5\nboot@${page}:40:1`);
      const a = fingerprintError("TypeError", "x is undefined", stack("https://www.jobcrawls.com/en/job/aaa/Co/cook"));
      const b = fingerprintError("TypeError", "x is undefined", stack("https://www.jobcrawls.com/fi/tyopaikat"));
      expect(a.groupId).toBe(b.groupId);
      expect(a.culpritFrame).toBe("<document> in render");
    });

    it("groups a stack overflow by its recursion loop, wherever the stack ran out and on whichever page", () => {
      const ids = new Set([
        fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/fi/tyopaikat", 0, 45)).groupId,
        fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/fi/tyopaikat", 1, 46)).groupId,
        fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/en/job/3cnC3RFmt/N-Clean-Oy/x", 4, 40)).groupId,
        fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/en/job/4P6vLiiT4/Palloliitto/y", 5, 50)).groupId,
        // The injected script renamed its looping pair between versions.
        fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/fi/tyopaikat", 3, 47, ["xk", "vk"])).groupId,
        fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/en/job/3xYAscTct/KeyStaff-Oy/z", 2, 47, ["Jk", "Hk"])).groupId,
      ]);
      expect(ids.size).toBe(1);
    });

    it("keeps different recursion loops apart, and leaves other errors on their top frames", () => {
      const ours = parseStack(Array.from({ length: 20 }, () => "walk@https://www.jobcrawls.com/assets/chunks/tree-Ab12Cd34.js:3:9").join("\n"));
      const injected = fingerprintError("RangeError", overflow, loop("https://www.jobcrawls.com/fi/tyopaikat", 0, 45));
      const fromBundle = fingerprintError("RangeError", overflow, ours);
      expect(fromBundle.groupId).not.toBe(injected.groupId);
      expect(fromBundle.culpritFrame).toBe("assets/chunks/tree.js in walk");
      const notOverflow = fingerprintError("TypeError", "x is undefined", ours);
      expect(notOverflow.groupId).not.toBe(fromBundle.groupId);
    });
  });

  it("works with no stack at all", () => {
    const fp = fingerprintError("Message", "Mapbox said no", []);
    expect(fp.groupId).toMatch(/^[0-9a-f]{16}$/);
    expect(fp.culpritFrame).toBe("");
  });
});
