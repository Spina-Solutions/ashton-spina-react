/**
 * The daily arrivals counted from the CDN's logs (server-arrivals.ts), one row per UTC day in the
 * ProductEvents table: totals only.
 *
 *   pk bucketKey `tally:arrivals`   sk eventId `<yyyy-mm-dd>`   total, groups, left, whole, asOf, ttl
 *
 * Like the consent tally the rows have no dayBucket, so no event report sees them.
 */
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getDynamoDbDocumentClient } from "../errors/dynamodb-client";
import { errorTrackingPrefix } from "../errors/error-tracking-config";
import { productEventsTableName, productEventTtl } from "./product-events-store";
import type { DayArrivals } from "./server-arrivals";

export const ARRIVALS_BUCKET = "tally:arrivals";

export interface ArrivalDay extends DayArrivals {
  day: string;
  /** False for the day the logs began: it holds only the rest of that day. */
  whole: boolean;
  asOf: string;
}
export interface ArrivalDayStore {
  put(row: ArrivalDay, now: Date): Promise<void>;
  has(day: string): Promise<boolean>;
  /** Every row from `from` to `to` (inclusive, yyyy-mm-dd). */
  read(from: string, to: string): Promise<ArrivalDay[]>;
  /** The first day there is, or null. */
  first(): Promise<string | null>;
}

function dynamoStore(prefix: string): ArrivalDayStore {
  const TableName = productEventsTableName(prefix);
  const db = getDynamoDbDocumentClient;
  return {
    async put({ day, ...row }, now) {
      await db().send(new PutCommand({ TableName, Item: { bucketKey: ARRIVALS_BUCKET, eventId: day, ...row, ttl: productEventTtl(now) } }));
    },
    async has(day) {
      const found = await db().send(new GetCommand({ TableName, Key: { bucketKey: ARRIVALS_BUCKET, eventId: day }, ProjectionExpression: "eventId" }));
      return Boolean(found.Item);
    },
    async read(from, to) {
      // At most a month of small rows (reports.ts MAX_DAYS): one page.
      const found = await db().send(new QueryCommand({
        TableName,
        KeyConditionExpression: "bucketKey = :b AND eventId BETWEEN :from AND :to",
        ExpressionAttributeValues: { ":b": ARRIVALS_BUCKET, ":from": from, ":to": to },
      }));
      return (found.Items ?? []).map(({ eventId, total, groups, left, whole, asOf }) => ({ day: eventId, total, groups, left, whole, asOf }) as ArrivalDay);
    },
    async first() {
      const found = await db().send(new QueryCommand({
        TableName, Limit: 1, ProjectionExpression: "eventId",
        KeyConditionExpression: "bucketKey = :b", ExpressionAttributeValues: { ":b": ARRIVALS_BUCKET },
      }));
      return (found.Items?.[0]?.eventId as string | undefined) ?? null;
    },
  };
}

export function createMemoryArrivalDayStore(): ArrivalDayStore & { rows: Map<string, ArrivalDay> } {
  const rows = new Map<string, ArrivalDay>();
  return {
    rows,
    put: async (row) => void rows.set(row.day, row),
    has: async (day) => rows.has(day),
    read: async (from, to) => [...rows.values()].filter((r) => r.day >= from && r.day <= to),
    first: async () => [...rows.keys()].sort()[0] ?? null,
  };
}

let store: ArrivalDayStore | null = null;
export function getArrivalDayStore(): ArrivalDayStore {
  if (store) return store;
  const prefix = errorTrackingPrefix();
  store = prefix ? dynamoStore(prefix) : createMemoryArrivalDayStore();
  return store;
}
export function setArrivalDayStoreForTests(next: ArrivalDayStore | null): void {
  store = next;
}
