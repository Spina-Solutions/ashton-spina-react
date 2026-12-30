/**
 * Counts who arrived in a day from the CDN's logs, which hold no IP address, cookie or id
 * (server-log-fields.ts). It sees everyone, whatever they answered in the cookie banner, and leaves
 * out what is not a person. The rules follow jobcrawls (web-app/lambda/utils/lake/server-arrivals.ts):
 *
 *   A page load   GET of an HTML page that was answered 200 or 304.
 *   Left out      programs that say so, clients that are no known browser, our own tools, Meta's link
 *                 checker, loads nothing went on to use (no script, picture or data asked for by the
 *                 page: prefetches and fetch-only clients), and bursts "from Google" by one browser.
 *   Direct loads  (no referrer, tag or click id) are what most programs look like, so they also need a
 *                 sign of a person: the banner's activity beacon, or something asked for 10 seconds on.
 *                 jobcrawls asks this only of desktops abroad; our visitors come from everywhere.
 *   Arrivals      loads from outside the site. The same browser and country coming back the same way
 *                 within half an hour is one arrival.
 *
 * Two people with the same browser and country can look like one, and someone who opens a page
 * directly and only reads it for a moment is missed, so the number is "at least".
 */
import { classifyTrafficSource, detectClickIdParam, detectInAppBrowser, isSignInOrOwnHost, trafficSourceKey } from "../../utils/analytics/traffic-source";
import { pageTemplateForPath } from "../../utils/analytics/page-template";
import { parseUserAgentBrowser } from "../user-agent";
import { SERVER_LOG_PREFIX, type ServerLogLine } from "./server-log-fields";

export const ARRIVAL_GROUPS = ["source", "door", "device", "browser", "country"] as const;
export type ArrivalGroup = (typeof ARRIVAL_GROUPS)[number];
export type ArrivalGroups = Record<ArrivalGroup, Record<string, number>>;

export interface DayArrivals {
  total: number;
  groups: ArrivalGroups;
  /** Page loads that were left out, by reason. */
  left: { bots: number; unused: number; idle: number; bursts: number; repeats: number };
}

const HOUR = 3_600_000;
const HOSTS = new Set(["ashtonspina.com", "www.ashtonspina.com"]);
const NOT_A_PAGE = /^\/(api|assets|photography|ledger|recordings|robots\.txt|sitemap|llms\.txt|manifest|favicon|\.well-known)(?:[/.]|$)/i;
/** Beacons a page sends only for a person: the banner after a tap, key or scroll, and events after a yes. */
const SIGNS = new Set(["/api/consent-tally", "/api/track-event"]);
/** The Claude apps' built-in browser: our own sessions looking at the site. */
const OWN_TOOL = /\bClaude\/\d/;
const META_CHECK_COUNTRIES = new Set(["US", "SE", "IE"]);
const META_APP = /FBAN|FBAV|FB_IAB|FBIOS|Instagram/;
const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

/** A page's own requests come within this of its load; a moment before is two edges' clocks. */
const USE_WINDOW = 60_000;
const CLOCKS = 2_000;
const ENGAGED_AFTER = 10_000;
const VISIT = 30 * 60_000;
const BURST_WINDOW = 5 * 60_000;
/** That many other loads "from a search engine" by one browser around one make it a program. */
const BURST_MIN = 5;

interface Load {
  ts: number;
  path: string;
  /** User agent and country: the nearest thing to a browser without an id. */
  who: string;
  key: string;
  params: Record<string, string>;
  direct: boolean;
  outside: boolean;
  search: boolean;
  from: string;
  country: string;
  browser: string;
  device: string;
}

const present = (v: string | undefined) => (!v || v === "-" ? "" : v);
function decode(v: string): string {
  try {
    return decodeURIComponent(v.replace(/\+/g, " "));
  } catch {
    return v;
  }
}
const cleanPath = (path: string) => decode(decode(path.split(/[?#]/)[0] ?? "/")).replace(/\/+$/, "") || "/";
const push = <K>(map: Map<K, number[]>, key: K, t: number) => {
  const list = map.get(key);
  if (list) list.push(t);
  else map.set(key, [t]);
};
const within = (times: number[] | undefined, from: number, to: number) => (times ?? []).some((t) => t >= from && t <= to);

function urlOf(raw: string): URL | null {
  try {
    return raw ? new URL(raw) : null;
  } catch {
    return null;
  }
}

/** The log folders to read for a day: its own hours, and one on each side for visits across midnight. */
export function hourPrefixes(day: string): string[] {
  const start = Date.parse(`${day}T00:00:00Z`);
  return Array.from({ length: 26 }, (_, i) => {
    const at = new Date(start + (i - 1) * HOUR).toISOString();
    return `${SERVER_LOG_PREFIX}${at.slice(0, 10).replaceAll("-", "/")}/${at.slice(11, 13)}/`;
  });
}

export function createArrivalsCounter(day: string) {
  const start = Date.parse(`${day}T00:00:00Z`);
  const end = start + 24 * HOUR;
  const loads: Load[] = [];
  /** Requests that name one of our pages as their referrer, by that page and browser. */
  const uses = new Map<string, number[]>();
  const signs = new Map<string, number[]>();
  const left: DayArrivals["left"] = { bots: 0, unused: 0, idle: 0, bursts: 0, repeats: 0 };
  let lines = 0;

  function add(line: ServerLogLine): void {
    const ts = Number(present(line["timestamp(ms)"]));
    if (!Number.isFinite(ts) || ts <= 0) return;
    if (!HOSTS.has(present(line["x-host-header"]).toLowerCase())) return;
    if (ts >= start && ts < end) lines += 1;

    const ua = decode(present(line["cs(User-Agent)"]));
    const country = present(line["c-country"]).toUpperCase() || "unknown";
    const who = `${ua}\n${country}`;
    const path = cleanPath(present(line["cs-uri-stem"]) || "/");
    const method = present(line["cs-method"]).toUpperCase();
    const referrer = urlOf(decode(present(line["cs(Referer)"])));
    const refHost = referrer?.hostname.toLowerCase() ?? "";
    if (referrer && HOSTS.has(refHost)) {
      const page = cleanPath(referrer.pathname);
      // A page naming itself is a reload, or a program that sends every address as its own referrer.
      if (page !== path) push(uses, `${page}\n${who}`, ts);
      if (method === "POST" && SIGNS.has(path)) push(signs, `${page}\n${who}`, ts);
    }

    const status = Number(present(line["sc-status"]));
    if (method !== "GET" || (status !== 200 && status !== 304)) return;
    // A 304 has no content type of its own.
    const type = present(line["sc-content-type"]).toLowerCase();
    if (type ? !type.startsWith("text/html") : status !== 304 || /\.[a-z0-9]+$/i.test(path)) return;
    if (NOT_A_PAGE.test(path)) return;

    const agent = parseUserAgentBrowser(ua);
    const metaCheck = /(?:^|\.)facebook\.com$/.test(refHost) && META_CHECK_COUNTRIES.has(country) && !META_APP.test(ua);
    if (agent.isBot || agent.browser === "Unknown" || agent.browser === "Other" || OWN_TOOL.test(ua) || metaCheck) {
      if (ts >= start && ts < end) left.bots += 1;
      return;
    }

    const query = new URLSearchParams(decode(present(line["cs-uri-query"])));
    const own = Boolean(refHost) && isSignInOrOwnHost(refHost);
    const params: Record<string, string> = {};
    for (const k of UTM) {
      const v = query.get(k);
      if (v) params[k] = v;
    }
    const click = detectClickIdParam(query);
    if (click) params.click_id_param = click;
    const app = detectInAppBrowser(ua);
    if (app) params.in_app_browser = app;
    if (refHost && !own) params.referrer_host = refHost;
    const source = classifyTrafficSource(params);
    loads.push({
      ts, path, who, country, params,
      key: `${path}\n${who}`,
      direct: source.channel === "direct",
      outside: !own,
      search: source.channel === "search",
      from: `${path}\n${refHost}\n${UTM.map((k) => params[k] ?? "").join("|")}|${click ?? ""}`,
      browser: agent.browser,
      device: agent.deviceFormFactor || "unknown",
    });
  }

  function finish(): DayArrivals {
    loads.sort((a, b) => a.ts - b.ts);
    const searches = new Map<string, number[]>();
    for (const l of loads) if (l.search) push(searches, l.who, l.ts);
    const groups: ArrivalGroups = { source: {}, door: {}, device: {}, browser: {}, country: {} };
    const bump = (group: ArrivalGroup, key: string) => (groups[group][key] = (groups[group][key] ?? 0) + 1);
    /** When each browser last had a counted page, and last came to a page from the same place. */
    const seen = new Map<string, number>();
    let total = 0;

    for (const l of loads) {
      const today = l.ts >= start && l.ts < end;
      const drop = (why: keyof typeof left) => {
        if (today) left[why] += 1;
      };
      const sign = within(signs.get(l.key), l.ts - CLOCKS, l.ts + VISIT);
      if (!sign && !within(uses.get(l.key), l.ts - CLOCKS, l.ts + USE_WINDOW)) {
        drop("unused");
        continue;
      }
      if (l.search && (searches.get(l.who) ?? []).filter((t) => Math.abs(t - l.ts) <= BURST_WINDOW).length > BURST_MIN) {
        drop("bursts");
        continue;
      }
      if (l.direct && l.outside && !sign && !within(uses.get(l.key), l.ts + ENGAGED_AFTER, l.ts + VISIT)) {
        drop("idle");
        continue;
      }
      // Coming back directly continues whatever visit this browser had; from another site, only the
      // same link again does (a reload or a restored tab sends its referrer once more).
      const cameFrom = `${l.who}\n${l.from}`;
      const last = seen.get(l.direct ? l.who : cameFrom);
      const repeat = last !== undefined && l.ts - last <= VISIT;
      seen.set(l.who, l.ts);
      seen.set(cameFrom, l.ts);
      if (!l.outside || !today) continue;
      if (repeat) {
        left.repeats += 1;
        continue;
      }
      total += 1;
      const source = classifyTrafficSource(l.params);
      bump("source", trafficSourceKey(source.channel, source.platform));
      bump("door", pageTemplateForPath(l.path));
      bump("device", l.device);
      bump("browser", l.browser);
      bump("country", l.country);
    }
    return { total, groups, left };
  }

  return { add, finish, lines: () => lines };
}

/** Reads one log file's text: one JSON object per line. A damaged line is skipped, never fatal. */
export function addLogText(add: (line: ServerLogLine) => void, text: string): void {
  for (const raw of text.split("\n")) {
    if (!raw.startsWith("{")) continue;
    try {
      add(JSON.parse(raw) as ServerLogLine);
    } catch {
      // Skipped.
    }
  }
}
