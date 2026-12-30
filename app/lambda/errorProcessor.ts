/**
 * ErrorProcessorFunction (cdk/lib/observability-errors.ts): SQS consumer for the `${prefix}-ClientErrors`
 * queue that POST /api/client-error and the server-side ingest fill (spec 14, B2). Each message is
 * one error report; processErrorReport symbolicates, fingerprints, upserts the group, stores a
 * sample and sends alerts. A message that cannot be parsed is acknowledged (retrying it would only
 * poison the queue); a storage failure is reported as a partial batch failure so SQS retries that
 * message alone and finally moves it to the DLQ.
 */
import type { SQSBatchItemFailure, SQSBatchResponse, SQSHandler } from "aws-lambda";
import { randomUUID } from "node:crypto";
import { parseErrorReport } from "../utils/errors/error-report";
import type { QueuedErrorReport } from "../server/errors/types";
import { processErrorReport } from "../server/errors/process-error-report";

const ORIGINS = ["browser", "static", "server", "mobile"] as const;

/** Rebuilds a trusted QueuedErrorReport from a queue message body, or null if it is not one. */
export function parseQueuedReport(body: string): QueuedErrorReport | null {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = parseErrorReport(raw);
  if (!parsed.ok) return null;
  const extra = raw as Record<string, unknown>;
  const str = (v: unknown, max = 100) => (typeof v === "string" && v ? v.slice(0, max) : undefined);
  const origin = ORIGINS.find((o) => o === extra.origin) ?? "browser";
  return {
    ...parsed.report,
    eventId: str(extra.eventId, 64) ?? randomUUID(),
    receivedAt: str(extra.receivedAt, 40) ?? new Date().toISOString(),
    origin,
    browser: str(extra.browser, 60),
    platform: str(extra.platform, 40),
    deviceFormFactor: str(extra.deviceFormFactor, 20),
    pageTemplate: str(extra.pageTemplate, 40),
  };
}

export const handler: SQSHandler = async (event): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchItemFailure[] = [];
  for (const record of event.Records) {
    const report = parseQueuedReport(record.body);
    if (!report) {
      console.error(`[error-processor] Unparseable message ${record.messageId}; acking to avoid a poison loop`);
      continue;
    }
    try {
      const result = await processErrorReport(report);
      console.log(`[error-processor] ${result.status}${result.groupId ? ` group=${result.groupId}` : ""}${result.alerts.length ? ` alerts=${result.alerts.join(",")}` : ""}`);
    } catch (error) {
      console.error(`[error-processor] message ${record.messageId} failed:`, error);
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
