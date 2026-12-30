/**
 * ProductEvents: one DynamoDB row per product event (`${OBSERVABILITY_PREFIX}-ProductEvents`,
 * cdk/lib/observability.ts), the same table shape as jobcrawls' ProductEventsTable:
 *
 *   pk bucketKey   `user:<auth0 sub>` when signed in, else `visitor:<as_aid>`, else `session:<as_sid>`
 *   sk eventId     `<ISO timestamp>#<8 random hex>`, so a bucket reads in time order
 *   GSI DayIndex   dayBucket (yyyy-mm-dd) + eventId: every event of a day, which the read tools use
 *   ttl            13 months
 *
 * Without OBSERVABILITY_PREFIX (local dev, tests) rows go to an in-memory list instead.
 */
import { randomUUID } from "node:crypto";
import { BatchWriteCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getDynamoDbDocumentClient } from "../errors/dynamodb-client";
import { errorTrackingPrefix } from "../errors/error-tracking-config";

export const PRODUCT_EVENT_RETENTION_DAYS = 395;
export const DAY_INDEX = "DayIndex";

export type EventParamValue = string | number | boolean | null;

export interface ProductEventRow {
  bucketKey: string;
  eventId: string;
  dayBucket: string;
  eventName: string;
  timestamp: string;
  params: Record<string, EventParamValue>;
  sessionId?: string;
  visitorId?: string;
  signedIn: boolean;
  countryCode?: string;
  deviceFormFactor?: string;
  platform?: string;
  browser?: string;
  ttl: number;
}

export interface ProductEventStore {
  put(row: ProductEventRow): Promise<void>;
  /** Every event of one day (UTC), oldest first, at most `limit`. */
  listDay(day: string, limit: number): Promise<ProductEventRow[]>;
  /** Deletes every event in one bucket (account deletion); returns how many went. */
  deleteBucket(bucketKey: string): Promise<number>;
}

/** The bucket a signed-in user's events are written to (track-event-route.ts). */
export function userBucketKey(userId: string): string {
  return `user:${userId}`;
}

export function productEventsTableName(prefix: string): string {
  return `${prefix}-ProductEvents`;
}

function dynamoStore(prefix: string): ProductEventStore {
  const table = productEventsTableName(prefix);
  return {
    async put(row) {
      await getDynamoDbDocumentClient().send(new PutCommand({ TableName: table, Item: row }));
    },
    async listDay(day, limit) {
      const rows: ProductEventRow[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const res = await getDynamoDbDocumentClient().send(
          new QueryCommand({
            TableName: table,
            IndexName: DAY_INDEX,
            KeyConditionExpression: "dayBucket = :d",
            ExpressionAttributeValues: { ":d": day },
            ExclusiveStartKey: startKey,
            Limit: Math.min(1000, limit - rows.length),
          }),
        );
        rows.push(...((res.Items ?? []) as ProductEventRow[]));
        startKey = res.LastEvaluatedKey;
      } while (startKey && rows.length < limit);
      return rows;
    },
    async deleteBucket(bucketKey) {
      let deleted = 0;
      let startKey: Record<string, unknown> | undefined;
      do {
        const res = await getDynamoDbDocumentClient().send(
          new QueryCommand({
            TableName: table,
            KeyConditionExpression: "bucketKey = :b",
            ExpressionAttributeValues: { ":b": bucketKey },
            ProjectionExpression: "bucketKey, eventId",
            ExclusiveStartKey: startKey,
          }),
        );
        const keys = (res.Items ?? []) as Array<{ bucketKey: string; eventId: string }>;
        for (let i = 0; i < keys.length; i += 25) {
          let pending: Record<string, unknown>[] | undefined = keys
            .slice(i, i + 25)
            .map((k) => ({ DeleteRequest: { Key: { bucketKey: k.bucketKey, eventId: k.eventId } } }));
          for (let attempt = 0; pending?.length && attempt < 5; attempt++) {
            if (attempt) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
            const out = await getDynamoDbDocumentClient().send(
              new BatchWriteCommand({ RequestItems: { [table]: pending as never } }),
            );
            pending = out.UnprocessedItems?.[table] as Record<string, unknown>[] | undefined;
          }
          if (pending?.length) throw new Error(`ProductEvents: ${pending.length} deletes left unprocessed`);
        }
        deleted += keys.length;
        startKey = res.LastEvaluatedKey;
      } while (startKey);
      return deleted;
    },
  };
}

export function createMemoryProductEventStore(): ProductEventStore & { rows: ProductEventRow[] } {
  const rows: ProductEventRow[] = [];
  return {
    rows,
    async put(row) {
      rows.push(row);
      if (rows.length > 20_000) rows.shift();
    },
    async listDay(day, limit) {
      return rows.filter((r) => r.dayBucket === day).sort((a, b) => (a.eventId < b.eventId ? -1 : 1)).slice(0, limit);
    },
    async deleteBucket(bucketKey) {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].bucketKey === bucketKey) rows.splice(i, 1);
      return before - rows.length;
    },
  };
}

let store: ProductEventStore | null = null;

export function getProductEventStore(): ProductEventStore {
  if (store) return store;
  const prefix = errorTrackingPrefix();
  store = prefix ? dynamoStore(prefix) : createMemoryProductEventStore();
  return store;
}

export function setProductEventStoreForTests(next: ProductEventStore | null): void {
  store = next;
}

export function newEventId(now: Date): string {
  return `${now.toISOString()}#${randomUUID().slice(0, 8)}`;
}

export function productEventTtl(now: Date): number {
  return Math.floor(now.getTime() / 1000) + PRODUCT_EVENT_RETENTION_DAYS * 86_400;
}
