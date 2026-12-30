import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { countArrivals, type LogFiles } from "../../lambda/serverArrivals";
import { createMemoryArrivalDayStore } from "../../server/analytics/arrival-days";
import { createArrivalsCounter, hourPrefixes } from "../../server/analytics/server-arrivals";
import { SERVER_LOG_FIELDS, type ServerLogLine } from "../../server/analytics/server-log-fields";

const DAY = "2027-01-05";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const SITE = "https://www.ashtonspina.com";
const at = (time: string, plus = 0) => Date.parse(`${DAY}T${time}Z`) + plus * 1000;

type Extra = { ua?: string; from?: string; query?: string; country?: string; status?: string; type?: string; host?: string };
const line = (ts: number, method: string, path: string, x: Extra): ServerLogLine => ({
  "timestamp(ms)": String(ts), "cs-method": method, "x-host-header": x.host ?? "www.ashtonspina.com", "cs-uri-stem": path, "cs-uri-query": x.query ?? "-",
  "cs(Referer)": x.from ? encodeURIComponent(x.from) : "-", "cs(User-Agent)": encodeURIComponent(x.ua ?? IPHONE), "sc-status": x.status ?? "200",
  "sc-content-type": x.type ?? "text/html;charset=utf-8", "c-country": x.country ?? "DE",
});
const load = (ts: number, path: string, x: Extra = {}) => line(ts, "GET", path, x);
/** Something the page at `path` asked for. */
const use = (ts: number, path: string, x: Extra = {}) => line(ts, "GET", "/assets/entry.js", { ...x, type: "text/javascript", from: SITE + path });
const sign = (ts: number, path: string, x: Extra = {}) => line(ts, "POST", "/api/consent-tally", { ...x, status: "204", type: "-", from: SITE + path });
const count = (...lines: ServerLogLine[]) => {
  const c = createArrivalsCounter(DAY);
  for (const l of lines) c.add(l);
  return c.finish();
};
const GOOGLE = "https://www.google.com/";
const noon = at("12:00:00");

describe("counting arrivals from the server logs", () => {
  it("keeps no field that could name a visitor", () => {
    expect(SERVER_LOG_FIELDS.filter((f) => /ip|forwarded|cookie|port|request-id/i.test(f))).toEqual([]);
  });

  it("counts a visit from a search and splits it", () => {
    const day = count(load(noon, "/consulting", { from: GOOGLE }), use(noon + 300, "/consulting"));
    expect(day).toMatchObject({
      total: 1,
      groups: { source: { "search/Google": 1 }, door: { consulting: 1 }, device: { phone: 1 }, browser: { Safari: 1 }, country: { DE: 1 } },
    });
  });

  it("leaves out programs, prefetches and other sites' hosts", () => {
    const bot = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
    const headless = CHROME.replace("Chrome/", "HeadlessChrome/");
    const day = count(
      ...[bot, headless, "python-requests/2.32", ""].flatMap((ua) => [load(noon, "/", { ua }), use(noon + 300, "/", { ua })]),
      load(noon, "/", { from: GOOGLE }),
      load(noon, "/", { host: "d111.cloudfront.net" }),
      load(noon, "/recordings", { from: GOOGLE }),
      load(noon, "/x", { status: "302" }),
    );
    expect(day).toMatchObject({ total: 0, left: { bots: 4, unused: 1 } });
  });

  it("wants a sign of a person for a direct load", () => {
    const direct = (ua: string, ...more: ServerLogLine[]) => count(load(noon, "/", { ua }), use(noon + 300, "/", { ua }), ...more);
    expect(direct(CHROME)).toMatchObject({ total: 0, left: { idle: 1 } });
    expect(direct(CHROME, sign(noon + 4000, "/", { ua: CHROME })).total).toBe(1);
    expect(direct(CHROME, use(noon + 25_000, "/", { ua: CHROME })).total).toBe(1);
    // Somebody else's sign.
    expect(direct(CHROME, sign(noon + 4000, "/", { ua: IPHONE })).total).toBe(0);
    expect(count(load(noon, "/", { query: "utm_source=reddit" }), use(noon + 300, "/")).groups.source).toEqual({ "social/Reddit": 1 });
  });

  it("counts one visit once", () => {
    const visit = (ts: number, x: Extra = {}) => [load(ts, "/", x), use(ts + 300, "/", x), sign(ts + 3000, "/", x)];
    // A second page, a reload, and a return from sign-in.
    const day = count(
      ...visit(noon, { from: GOOGLE }),
      load(noon + 60_000, "/privacy", { from: `${SITE}/` }), use(noon + 60_300, "/privacy"),
      ...visit(noon + 70_000, { from: GOOGLE }),
      ...visit(noon + 90_000, { from: "https://accounts.google.com/" }),
      ...visit(noon + 120_000),
    );
    expect(day).toMatchObject({ total: 1, left: { repeats: 2 } });
    expect(count(...visit(noon), ...visit(noon + 2 * 3_600_000), ...visit(noon + 1000, { country: "BR" })).total).toBe(3);
  });

  it("leaves out a program that says it comes from Google", () => {
    const lines = Array.from({ length: 12 }, (_, i) => [load(noon + i * 5000, `/p${i}`, { from: GOOGLE }), use(noon + i * 5000 + 200, `/p${i}`)]).flat();
    expect(count(...lines)).toMatchObject({ total: 0, left: { bursts: 12 } });
  });

  it("splits days at midnight and still sees across it", () => {
    const late = at("23:59:58");
    expect(count(load(late, "/", { from: GOOGLE }), use(late + 4000, "/")).total).toBe(1);
    const before = at("00:00:00") - 5000;
    expect(count(load(before, "/", { from: GOOGLE }), use(before + 300, "/")).total).toBe(0);
    expect(hourPrefixes(DAY)).toHaveLength(26);
    expect(hourPrefixes(DAY)[0]).toBe("cloudfront/2027/01/04/23/");
    expect(hourPrefixes(DAY)[25]).toBe("cloudfront/2027/01/06/00/");
  });
});

describe("the arrivals function", () => {
  const text = [load(noon, "/", { from: GOOGLE }), use(noon + 300, "/")].map((l) => JSON.stringify(l)).join("\n") + "\nbroken {\n";
  const files: LogFiles = {
    list: async (prefix) => (prefix === "cloudfront/2027/01/05/12/" ? [`${prefix}a.gz`] : []),
    read: async () => gzipSync(text),
  };

  it("marks the day the logs began as not whole, and counting again changes nothing", async () => {
    const days = createMemoryArrivalDayStore();
    const now = new Date(`${DAY}T15:40:00Z`);
    await countArrivals(files, days, now);
    await countArrivals(files, days, now);
    expect([...days.rows.values()]).toMatchObject([{ day: DAY, total: 1, whole: false, asOf: now.toISOString() }]);
    // The next morning corrects it, and a day without any lines is not a day with no visitors.
    await countArrivals(files, days, new Date("2027-01-06T03:40:00Z"));
    expect([...days.rows.keys()]).toEqual([DAY]);
    await days.put({ ...days.rows.get(DAY)!, day: "2027-01-04" }, now);
    await countArrivals(files, days, now);
    expect(days.rows.get(DAY)!.whole).toBe(true);
  });
});
