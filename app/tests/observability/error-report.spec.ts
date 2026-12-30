import { describe, expect, it } from "vitest";
import {
  ERROR_REPORT_MAX_BREADCRUMBS,
  ERROR_REPORT_MAX_MESSAGE_CHARS,
  ERROR_REPORT_MAX_STACK_CHARS,
  parseErrorReport,
  scrubPii,
  stripQueryAndHash,
  utf8ByteLength,
} from "../../utils/errors/error-report";

function parse(raw: unknown) {
  const result = parseErrorReport(raw);
  if (!result.ok) throw new Error("expected a valid report");
  return result.report;
}

describe("stripQueryAndHash", () => {
  it("removes the query string and hash from a path", () => {
    expect(stripQueryAndHash("/fi/job/abc?utm_source=x&email=a@b.fi#top")).toBe("/fi/job/abc");
  });
  it("reduces a full URL to its path", () => {
    expect(stripQueryAndHash("https://www.jobcrawls.com/company/acme?x=1")).toBe("/company/acme");
  });
  it("adds the leading slash and scrubs email addresses in the path", () => {
    expect(stripQueryAndHash("people/jane@example.com")).toBe("/people/[email]");
  });
});

describe("scrubPii", () => {
  it("masks emails and Finnish personal identity codes", () => {
    expect(scrubPii("mail anna.k@example.fi about 010190-123A")).toBe("mail [email] about [id]");
  });
});

describe("parseErrorReport", () => {
  it("refuses anything that is not an object", () => {
    expect(parseErrorReport(null).ok).toBe(false);
    expect(parseErrorReport("boom").ok).toBe(false);
    expect(parseErrorReport([]).ok).toBe(false);
  });

  it("accepts a minimal report and fills defaults", () => {
    const r = parse({ name: "TypeError", message: "x is undefined" });
    expect(r).toMatchObject({ kind: "error", level: "error", source: "app", path: "/", tags: {}, breadcrumbs: [] });
  });

  it("truncates long messages and stacks instead of rejecting them", () => {
    const r = parse({ name: "Error", message: "m".repeat(5000), stack: "s".repeat(50_000) });
    expect(r.message).toHaveLength(ERROR_REPORT_MAX_MESSAGE_CHARS);
    expect(r.stack).toHaveLength(ERROR_REPORT_MAX_STACK_CHARS);
  });

  it("keeps only the newest 30 breadcrumbs", () => {
    const breadcrumbs = Array.from({ length: 80 }, (_, i) => ({ category: "nav", message: `step ${i}` }));
    const r = parse({ name: "Error", message: "x", breadcrumbs });
    expect(r.breadcrumbs).toHaveLength(ERROR_REPORT_MAX_BREADCRUMBS);
    expect(r.breadcrumbs[0]!.message).toBe("step 50");
    expect(r.breadcrumbs[29]!.message).toBe("step 79");
  });

  it("drops the query string, hash and emails from the path and message", () => {
    const r = parse({ name: "Error", message: "failed for jane@example.com", path: "/fi/jobs?q=nurse&email=a@b.fi#x" });
    expect(r.path).toBe("/fi/jobs");
    expect(r.message).toBe("failed for [email]");
  });

  it("ignores an invalid release, locale and session id rather than rejecting", () => {
    const r = parse({ name: "Error", message: "x", release: "bad release!", locale: "not a locale", sessionId: "short" });
    expect(r.release).toBeUndefined();
    expect(r.locale).toBeUndefined();
    expect(r.sessionId).toBeUndefined();
  });

  it("keeps a good release, locale and session id", () => {
    const r = parse({ name: "Error", message: "x", release: "a".repeat(40), locale: "fi", sessionId: "11111111-2222-4333-8444-555555555555" });
    expect(r.release).toHaveLength(40);
    expect(r.locale).toBe("fi");
    expect(r.sessionId).toBeDefined();
  });

  it("reduces tags to short primitives, at most 10", () => {
    const tags = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`k${i}`, i]));
    const r = parse({ name: "Error", message: "x", tags: { ...tags, nested: { a: 1 }, long: "x".repeat(500) } });
    expect(Object.keys(r.tags).length).toBeLessThanOrEqual(10);
    expect(Object.values(r.tags).every((v) => ["string", "number", "boolean"].includes(typeof v))).toBe(true);
  });

  it("has no field for a user id or email", () => {
    const r = parse({ name: "Error", message: "x", userId: "auth0|123", email: "a@b.fi", user: { id: "1" } });
    expect(r).not.toHaveProperty("userId");
    expect(r).not.toHaveProperty("email");
    expect(r).not.toHaveProperty("user");
  });
});

describe("utf8ByteLength", () => {
  it("counts bytes, not characters", () => {
    expect(utf8ByteLength("ä")).toBe(2);
  });
});
