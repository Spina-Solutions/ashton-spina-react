/**
 * Hands a validated error report to the pipeline. In AWS (OBSERVABILITY_PREFIX set) it goes on the SQS queue
 * `${prefix}-ClientErrors`: an error storm must never write to DynamoDB from the request handler.
 * The queue URL is looked up by name (sqs:GetQueueUrl) and cached, so the handlers need no new env
 * var. Without OBSERVABILITY_PREFIX (local dev) the report is processed inline against the in-memory store.
 *
 * Never throws: error reporting must not be able to break the request that triggered it.
 */
import { GetQueueUrlCommand, SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import type { QueuedErrorReport } from "./types";
import { errorTableNames, errorTrackingPrefix } from "./error-tracking-config";
import { processErrorReport } from "./process-error-report";

export type EnqueueOutcome = "queued" | "processed-inline" | "failed";

let sqs: SQSClient | null = null;
let queueUrl: { name: string; url: string } | null = null;
/** After an AccessDenied (a Lambda without send permission) stop trying for the life of the container. */
let disabled = false;

async function resolveQueueUrl(name: string): Promise<string> {
  if (queueUrl?.name === name) return queueUrl.url;
  sqs ??= new SQSClient({ region: process.env.AWS_REGION || "eu-central-1" });
  const res = await sqs.send(new GetQueueUrlCommand({ QueueName: name }));
  if (!res.QueueUrl) throw new Error(`Queue ${name} has no URL`);
  queueUrl = { name, url: res.QueueUrl };
  return res.QueueUrl;
}

export async function enqueueErrorReport(report: QueuedErrorReport): Promise<EnqueueOutcome> {
  try {
    const prefix = errorTrackingPrefix();
    if (!prefix) {
      await processErrorReport(report);
      return "processed-inline";
    }
    if (disabled) return "failed";
    const url = await resolveQueueUrl(errorTableNames(prefix).queue);
    sqs ??= new SQSClient({ region: process.env.AWS_REGION || "eu-central-1" });
    await sqs.send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify(report) }));
    return "queued";
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === "AccessDenied" || name === "AccessDeniedException") {
      disabled = true;
      console.error("[error-tracking] no permission to send to the error queue; disabled in this container");
    } else {
      console.error("[error-tracking] could not enqueue error report", name ?? err);
    }
    return "failed";
  }
}

export function resetEnqueueStateForTests(): void {
  sqs = null;
  queueUrl = null;
  disabled = false;
}
