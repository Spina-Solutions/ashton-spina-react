/**
 * ServerArrivalsFunction (cdk/lib/observability.ts): every three hours, counts today's arrivals from
 * the CDN's logs, and yesterday's too until 06:00 UTC, because late lines keep coming. Only the
 * day's totals are kept (server/analytics/arrival-days.ts); the logs expire by themselves.
 */
import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { getArrivalDayStore, type ArrivalDayStore } from "../server/analytics/arrival-days";
import { addLogText, createArrivalsCounter, hourPrefixes } from "../server/analytics/server-arrivals";

export interface LogFiles {
  list(prefix: string): Promise<string[]>;
  read(key: string): Promise<Uint8Array>;
}

function bucketFiles(Bucket: string): LogFiles {
  const s3 = new S3Client({});
  return {
    async list(Prefix) {
      const keys: string[] = [];
      let ContinuationToken: string | undefined;
      do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }));
        for (const o of page.Contents ?? []) if (o.Key && o.Size) keys.push(o.Key);
        ContinuationToken = page.NextContinuationToken;
      } while (ContinuationToken);
      return keys;
    },
    async read(Key) {
      const file = await s3.send(new GetObjectCommand({ Bucket, Key }));
      return file.Body!.transformToByteArray();
    },
  };
}

const AT_ONCE = 32;
const textOf = (b: Uint8Array) => (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : Buffer.from(b)).toString("utf8");

export async function countDay(day: string, files: LogFiles, days: ArrivalDayStore, now: Date): Promise<void> {
  const counter = createArrivalsCounter(day);
  const keys = (await Promise.all(hourPrefixes(day).map((p) => files.list(p)))).flat();
  for (let i = 0; i < keys.length; i += AT_ONCE) {
    for (const body of await Promise.all(keys.slice(i, i + AT_ONCE).map((k) => files.read(k)))) addLogText(counter.add, textOf(body));
  }
  // No lines is no count: a day before the logs began, or a delivery that stopped.
  if (counter.lines() === 0) {
    console.log(`[server-arrivals] ${day}: no log lines`);
    return;
  }
  const before = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const counted = counter.finish();
  await days.put({ day, ...counted, whole: await days.has(before), asOf: now.toISOString() }, now);
  console.log(`[server-arrivals] ${day}: ${JSON.stringify({ files: keys.length, lines: counter.lines(), total: counted.total, left: counted.left })}`);
}

export async function countArrivals(files: LogFiles, days: ArrivalDayStore, now: Date): Promise<void> {
  const today = now.toISOString().slice(0, 10);
  if (now.getUTCHours() < 6) await countDay(new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10), files, days, now);
  await countDay(today, files, days, now);
}

/** Throws on failure: Lambda tries again twice, and the next run counts the same day anew. */
export const handler = async (): Promise<void> => {
  const bucket = process.env.SERVER_LOGS_BUCKET;
  if (!bucket) throw new Error("SERVER_LOGS_BUCKET is not set");
  await countArrivals(bucketFiles(bucket), getArrivalDayStore(), new Date());
};
