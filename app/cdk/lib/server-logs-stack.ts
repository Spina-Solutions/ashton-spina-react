import * as cdk from "aws-cdk-lib";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";
import { SERVER_LOG_FIELDS, SERVER_LOG_PREFIX } from "../../server/analytics/server-log-fields";

export interface ServerLogsStackProps extends cdk.StackProps {
  distributionId: string;
  /** The log bucket in the main stack (cdk/lib/observability.ts), which must exist first. */
  bucketName: string;
}

/**
 * Turns on the CDN's request log and sends it to our own bucket in Frankfurt, without IP addresses
 * or cookies (server/analytics/server-log-fields.ts). CloudFront's log delivery can only be set up
 * in us-east-1, so it is a stack of its own. Ported from jobcrawls (cdk/lib/bot-analytics-stack.ts).
 */
export class ServerLogsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ServerLogsStackProps) {
    super(scope, id, props);
    const source = new logs.CfnDeliverySource(this, "Source", {
      name: `cloudfront-${props.distributionId}`,
      logType: "ACCESS_LOGS",
      resourceArn: `arn:aws:cloudfront::${this.account}:distribution/${props.distributionId}`,
    });
    const destination = new logs.CfnDeliveryDestination(this, "Destination", {
      name: "ashtonspina-server-logs-s3",
      destinationResourceArn: `arn:aws:s3:::${props.bucketName}/${SERVER_LOG_PREFIX.replace(/\/$/, "")}`,
      outputFormat: "json",
    });
    const delivery = new logs.CfnDelivery(this, "Delivery", {
      deliverySourceName: source.name,
      deliveryDestinationArn: destination.attrArn,
      recordFields: [...SERVER_LOG_FIELDS],
      s3SuffixPath: "{yyyy}/{MM}/{dd}/{HH}",
      s3EnableHiveCompatiblePath: false,
    });
    delivery.addDependency(source);
    delivery.addDependency(destination);
  }
}
