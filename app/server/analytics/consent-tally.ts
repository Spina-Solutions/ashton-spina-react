/**
 * The consent tally: how often the cookie banner asked,
 * and how often each answer was given. It separates "few visitors" from "few visitors said yes",
 * which the consented product events (product-events-store.ts) cannot do: a "no" or an ignored
 * banner sends them nothing. jobcrawls counts choices the same way (web-app/server/analytics/consent-stats.ts).
 *
 * POST /api/consent-tally {outcome: shown|allow|decline, surface: web} adds one to that day's
 * totals. Nothing about the visitor is kept: no cookie is read or set, there is no id, and the IP
 * is only a transient rate-limit key. Bots are dropped by user agent.
 *
 * Stored in the ProductEvents table, one row per UTC day and surface:
 *   pk bucketKey `tally:consent`   sk eventId `<yyyy-mm-dd>#<surface>`   shown, allow, decline, ttl
 * The rows have no dayBucket, so the DayIndex (and every event report) never sees them, and no
 * account's bucket holds them, so account deletion has nothing to remove here.
 */
import { Hono } from "hono";
import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  CONSENT_TALLY_OUTCOMES,
  CONSENT_TALLY_SURFACES,
  type ConsentTallyOutcome,
  type ConsentTallySurface,
} from "../../utils/consent/consent-choice";
import { getDynamoDbDocumentClient } from "../errors/dynamodb-client";
import { errorTrackingPrefix } from "../errors/error-tracking-config";
import { clientIpOf } from "../client-ip";
import { parseUserAgentBrowser } from "../user-agent";
import { reportError } from "../observability";
import { productEventsTableName, productEventTtl } from "./product-events-store";
import { lastDays } from "./reports";

export const CONSENT_TALLY_BUCKET = "tally:consent";

export type TallyCounts = Record<ConsentTallyOutcome, number>;
export interface TallyRow extends TallyCounts {
  day: string;
  surface: ConsentTallySurface;
}

export interface ConsentTallyStore {
  increment(day: string, surface: ConsentTallySurface, outcome: ConsentTallyOutcome, now: Date): Promise<void>;
  /** Every row from `from` to `to` (inclusive, yyyy-mm-dd). */
  read(from: string, to: string): Promise<TallyRow[]>;
}

const emptyCounts = (): TallyCounts => ({ shown: 0, allow: 0, decline: 0 });

function dynamoStore(prefix: string): ConsentTallyStore {
  const table = productEventsTableName(prefix);
  return {
    async increment(day, surface, outcome, now) {
      await getDynamoDbDocumentClient().send(
        new UpdateCommand({
          TableName: table,
          Key: { bucketKey: CONSENT_TALLY_BUCKET, eventId: `${day}#${surface}` },
          UpdateExpression: "ADD #o :one SET #ttl = if_not_exists(#ttl, :ttl)",
          ExpressionAttributeNames: { "#o": outcome, "#ttl": "ttl" },
          ExpressionAttributeValues: { ":one": 1, ":ttl": productEventTtl(now) },
        }),
      );
    },
    async read(from, to) {
      const out: TallyRow[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const res = await getDynamoDbDocumentClient().send(
          new QueryCommand({
            TableName: table,
            KeyConditionExpression: "bucketKey = :b AND eventId BETWEEN :from AND :to",
            ExpressionAttributeValues: { ":b": CONSENT_TALLY_BUCKET, ":from": from, ":to": `${to}#~` },
            ExclusiveStartKey: startKey,
          }),
        );
        for (const item of res.Items ?? []) {
          const [day, surface] = String(item.eventId).split("#");
          if (!(CONSENT_TALLY_SURFACES as readonly string[]).includes(surface ?? "")) continue;
          out.push({ day: day!, surface: surface as ConsentTallySurface, shown: Number(item.shown) || 0, allow: Number(item.allow) || 0, decline: Number(item.decline) || 0 });
        }
        startKey = res.LastEvaluatedKey;
      } while (startKey);
      return out;
    },
  };
}

export function createMemoryConsentTallyStore(): ConsentTallyStore & { rows: Map<string, TallyRow> } {
  const rows = new Map<string, TallyRow>();
  return {
    rows,
    async increment(day, surface, outcome) {
      const key = `${day}#${surface}`;
      const row = rows.get(key) ?? { day, surface, ...emptyCounts() };
      row[outcome] += 1;
      rows.set(key, row);
    },
    async read(from, to) {
      return [...rows.values()].filter((r) => r.day >= from && r.day <= to);
    },
  };
}

let store: ConsentTallyStore | null = null;

export function getConsentTallyStore(): ConsentTallyStore {
  if (store) return store;
  const prefix = errorTrackingPrefix();
  store = prefix ? dynamoStore(prefix) : createMemoryConsentTallyStore();
  return store;
}

export function setConsentTallyStoreForTests(next: ConsentTallyStore | null): void {
  store = next;
}

// ── POST /api/consent-tally ─────────────────────────────────────────────────

const MAX_BODY_BYTES = 256;
const RATE_PER_MINUTE = 30;
const windows = new Map<string, { count: number; start: number }>();

function allow(ip: string, now = Date.now()): boolean {
  if (windows.size > 5000) for (const [k, w] of windows) if (now - w.start > 60_000) windows.delete(k);
  const w = windows.get(ip);
  if (!w || now - w.start >= 60_000) {
    windows.set(ip, { count: 1, start: now });
    return true;
  }
  w.count += 1;
  return w.count <= RATE_PER_MINUTE;
}

export function resetConsentTallyRateLimitForTests(): void {
  windows.clear();
}

export function parseTallyBody(raw: string): { outcome: ConsentTallyOutcome; surface: ConsentTallySurface } | null {
  if (raw.length > MAX_BODY_BYTES) return null;
  try {
    const body = JSON.parse(raw) as { outcome?: unknown; surface?: unknown };
    const outcome = (CONSENT_TALLY_OUTCOMES as readonly unknown[]).includes(body?.outcome) ? (body.outcome as ConsentTallyOutcome) : null;
    const surface = body?.surface === undefined ? "web" : (CONSENT_TALLY_SURFACES as readonly unknown[]).includes(body.surface) ? (body.surface as ConsentTallySurface) : null;
    return outcome && surface ? { outcome, surface } : null;
  } catch {
    return null;
  }
}

export const consentTallyRouter = new Hono();

consentTallyRouter.post("/", async (c) => {
  if (!allow(clientIpOf((name) => c.req.header(name)))) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
  const parsed = parseTallyBody(await c.req.text());
  if (!parsed) return c.json({ error: "invalid_request" }, 400);
  if (parseUserAgentBrowser(c.req.header("user-agent") ?? "").isBot) return c.body(null, 204);
  try {
    const now = new Date();
    await getConsentTallyStore().increment(now.toISOString().slice(0, 10), parsed.surface, parsed.outcome, now);
  } catch (error) {
    await reportError(error, { area: "consent-tally", path: "/api/consent-tally" });
  }
  return c.body(null, 204);
});

// ── The report ──────────────────────────────────────────────────────────────

const pct = (n: number, d: number): number | null => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

function summarise(c: TallyCounts) {
  const answered = c.allow + c.decline;
  return {
    ...c,
    answered,
    /** Asks nobody answered: closed the tab, kept browsing with the banner up. Never below 0 (a reload can answer an ask counted on the page before). */
    noAnswer: Math.max(0, c.shown - answered),
    /** Allowed, as a share of every ask: the share of first-time visitors the consented statistics can see. */
    optInRate: pct(c.allow, c.shown),
    /** Allowed, as a share of those who answered. */
    allowOfAnswered: pct(c.allow, answered),
  };
}

/** Per day and in total. Days are UTC. */
export async function getConsentRate(params: { days?: number }, tallies = getConsentTallyStore(), now = new Date()) {
  const days = lastDays(params.days ?? 7, now);
  const rows = await tallies.read(days[0]!, days[days.length - 1]!);
  const byDay = new Map(days.map((d) => [d, emptyCounts()]));
  const total = emptyCounts();
  const bySurface = Object.fromEntries(CONSENT_TALLY_SURFACES.map((s) => [s, emptyCounts()])) as Record<ConsentTallySurface, TallyCounts>;
  for (const r of rows) {
    const day = byDay.get(r.day);
    if (!day) continue;
    for (const o of CONSENT_TALLY_OUTCOMES) {
      day[o] += r[o];
      total[o] += r[o];
      bySurface[r.surface][o] += r[o];
    }
  }
  return {
    days: days.length,
    total: summarise(total),
    bySurface: Object.fromEntries(CONSENT_TALLY_SURFACES.map((s) => [s, summarise(bySurface[s])])) as Record<ConsentTallySurface, ReturnType<typeof summarise>>,
    series: days.map((d) => ({ day: d, ...summarise(byDay.get(d)!) })),
  };
}
