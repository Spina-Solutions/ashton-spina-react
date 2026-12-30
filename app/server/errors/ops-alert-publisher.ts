/**
 * Publishes an engineering alert to the alarm topic (the same SNS topic the CloudWatch alarms use,
 * emailed to ALARM_EMAIL). The topic ARN comes from OPS_ALERTS_TOPIC_ARN, set on the error
 * processor and digest Lambdas (cdk/lib/observability.ts). Ported from jobcrawls.
 */
import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";

export type OpsAlertPublisher = (subject: string, message: string) => Promise<void>;

let client: SNSClient | null = null;

export const publishOpsAlert: OpsAlertPublisher = async (subject, message) => {
  const topicArn = process.env.OPS_ALERTS_TOPIC_ARN?.trim();
  if (!topicArn) {
    console.log("[error-alerts] OPS_ALERTS_TOPIC_ARN not set; alert not sent:", subject);
    return;
  }
  client ??= new SNSClient({ region: process.env.AWS_REGION || "eu-central-1" });
  // SNS subjects are single-line ASCII, at most 100 characters.
  const safeSubject = `[ashtonspina] ${subject}`.replace(/[^\x20-\x7E]/g, "?").slice(0, 100);
  await client.send(new PublishCommand({ TopicArn: topicArn, Subject: safeSubject, Message: message }));
};
