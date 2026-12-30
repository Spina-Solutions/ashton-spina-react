import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaEventSources from "aws-cdk-lib/aws-lambda-event-sources";
import * as logs from "aws-cdk-lib/aws-logs";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import type * as sns from "aws-cdk-lib/aws-sns";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { SERVER_LOG_DAYS, SERVER_LOG_PREFIX } from "../../server/analytics/server-log-fields";

const __dirname = join(fileURLToPath(import.meta.url), "..");

export interface ObservabilityProps {
  /** Resource name prefix, `ashtonspina`. Must match OBSERVABILITY_PREFIX (server/errors/error-tracking-config.ts). */
  prefix: string;
  /** The existing alarm topic (ALARM_EMAIL); error alerts and the daily digest go there too. */
  alarmTopic: sns.ITopic;
  /** esbuild options shared with the RequestHandler. */
  bundling: nodejs.BundlingOptions;
}

/**
 * First-party error tracking and product analytics, ported from jobcrawls
 * (web-app/cdk/lib/observability-errors.ts and the ProductEvents table in vike-stack.ts):
 *
 *   ProductEvents           one row per product event (POST /api/track-event), 13-month TTL
 *   ErrorGroups/Events/History   error groups, 90 days of samples, status history
 *   ClientErrors queue + DLQ     POST /api/client-error and server errors land here, never on Dynamo directly
 *   ErrorProcessorFunction  symbolicates, groups, stores, alerts
 *   ErrorDailyDigestFunction     07:00 Helsinki summary to the alarm topic
 *   ObservabilityBucket     private: source maps under sourcemaps/{release}/ (90 days)
 *   ServerLogsBucket        private: the CDN's request log without IP addresses (14 days), written by
 *                           the delivery in cdk/lib/server-logs-stack.ts
 *   ServerArrivalsFunction  every three hours: that log into the day's arrival totals
 *
 * Tables are RETAIN: error and event history cannot be rebuilt. `grantRequestHandler` gives the
 * web Lambda what it needs and sets its env vars.
 */
export class Observability extends Construct {
  readonly bucket: s3.Bucket;
  readonly serverLogsBucketName: string;
  readonly productEvents: dynamodb.Table;
  readonly queue: sqs.Queue;
  private readonly errorTables: dynamodb.Table[];

  constructor(scope: Construct, id: string, props: ObservabilityProps) {
    super(scope, id);
    const { prefix, alarmTopic } = props;

    this.bucket = new s3.Bucket(this, "ObservabilityBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        { id: "sourcemaps-90d", prefix: "sourcemaps/", expiration: cdk.Duration.days(90) },
        // Session recordings; the privacy page promises this number (REPLAY_RETENTION_DAYS).
        { id: "replays-30d", prefix: "replays/", expiration: cdk.Duration.days(30) },
      ],
    });

    this.productEvents = new dynamodb.Table(this, "ProductEventsTable", {
      tableName: `${prefix}-ProductEvents`,
      partitionKey: { name: "bucketKey", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "eventId", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl",
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    this.productEvents.addGlobalSecondaryIndex({
      indexName: "DayIndex",
      partitionKey: { name: "dayBucket", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "eventId", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const groups = new dynamodb.Table(this, "ErrorGroupsTable", {
      tableName: `${prefix}-ErrorGroups`,
      partitionKey: { name: "groupId", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    groups.addGlobalSecondaryIndex({
      indexName: "StatusLastSeenIndex",
      partitionKey: { name: "status", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "lastSeen", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });
    const events = new dynamodb.Table(this, "ErrorEventsTable", {
      tableName: `${prefix}-ErrorEvents`,
      partitionKey: { name: "groupId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl",
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const history = new dynamodb.Table(this, "ErrorGroupHistoryTable", {
      tableName: `${prefix}-ErrorGroupHistory`,
      partitionKey: { name: "groupId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    this.errorTables = [groups, events, history];

    const dlq = new sqs.Queue(this, "ClientErrorsDlq", {
      queueName: `${prefix}-ClientErrorsDLQ`,
      retentionPeriod: cdk.Duration.days(14),
      enforceSSL: true,
    });
    this.queue = new sqs.Queue(this, "ClientErrorsQueue", {
      queueName: `${prefix}-ClientErrors`,
      // Well above the processor timeout so an in-flight batch is never delivered twice.
      visibilityTimeout: cdk.Duration.seconds(180),
      retentionPeriod: cdk.Duration.days(4),
      deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
      enforceSSL: true,
    });

    const env = {
      NODE_ENV: "production",
      OBSERVABILITY_PREFIX: prefix,
      OBSERVABILITY_BUCKET: this.bucket.bucketName,
      OPS_ALERTS_TOPIC_ARN: alarmTopic.topicArn,
    };
    const fnBase = {
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      bundling: props.bundling,
    } as const;

    const processor = new nodejs.NodejsFunction(this, "ErrorProcessorFunction", {
      ...fnBase,
      entry: join(__dirname, "../../lambda/errorProcessor.ts"),
      memorySize: 512,
      timeout: cdk.Duration.seconds(30),
      // A runaway producer should queue up, not fan out.
      reservedConcurrentExecutions: 2,
      environment: env,
      logGroup: new logs.LogGroup(this, "ErrorProcessorLogGroup", { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    processor.addEventSource(
      new lambdaEventSources.SqsEventSource(this.queue, { batchSize: 10, maxBatchingWindow: cdk.Duration.seconds(5), reportBatchItemFailures: true, maxConcurrency: 2 }),
    );
    for (const t of this.errorTables) t.grantReadWriteData(processor);
    this.bucket.grantRead(processor, "sourcemaps/*");
    alarmTopic.grantPublish(processor);

    const digest = new nodejs.NodejsFunction(this, "ErrorDailyDigestFunction", {
      ...fnBase,
      entry: join(__dirname, "../../lambda/errorDailyDigest.ts"),
      memorySize: 256,
      timeout: cdk.Duration.seconds(60),
      environment: env,
      logGroup: new logs.LogGroup(this, "ErrorDigestLogGroup", { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    for (const t of this.errorTables) t.grantReadData(digest);
    alarmTopic.grantPublish(digest);
    const schedulerRole = new iam.Role(this, "ErrorDigestSchedulerRole", { assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com") });
    digest.grantInvoke(schedulerRole);
    new scheduler.CfnSchedule(this, "ErrorDigestSchedule", {
      name: `${prefix}-ErrorDailyDigest`,
      scheduleExpression: "cron(0 7 * * ? *)",
      scheduleExpressionTimezone: "Europe/Helsinki",
      flexibleTimeWindow: { mode: "OFF" },
      state: "ENABLED",
      target: { arn: digest.functionArn, roleArn: schedulerRole.roleArn },
    });

    this.serverLogsBucketName = this.addServerLogs(props, fnBase, env);

    // A message in the DLQ means a report failed to store three times.
    const dlqAlarm = new cloudwatch.Alarm(this, "ClientErrorsDlqNotEmpty", {
      alarmDescription: "Error reports are failing to be stored (see the ErrorProcessorFunction logs).",
      metric: dlq.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(5) }),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    dlqAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));
    dlqAlarm.addOkAction(new cwActions.SnsAction(alarmTopic));
  }

  /** The log bucket, and the function that turns a day of it into totals (lambda/serverArrivals.ts). */
  private addServerLogs(props: ObservabilityProps, fnBase: object, env: Record<string, string>): string {
    const stack = cdk.Stack.of(this);
    // Named, because the delivery that writes to it is set up in another region (server-logs-stack.ts).
    const bucketName = `${props.prefix}-server-logs-${stack.account}`;
    const bucket = new s3.Bucket(this, "ServerLogsBucket", {
      bucketName,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [{ id: "server-logs", expiration: cdk.Duration.days(SERVER_LOG_DAYS) }],
    });
    // Only this account's log delivery may write, and only into its folder.
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: "AWSLogsDeliveryWrite",
        principals: [new iam.ServicePrincipal("delivery.logs.amazonaws.com")],
        actions: ["s3:PutObject"],
        resources: [bucket.arnForObjects(`${SERVER_LOG_PREFIX}*`)],
        conditions: {
          StringEquals: { "s3:x-amz-acl": "bucket-owner-full-control", "aws:SourceAccount": stack.account },
          ArnLike: { "aws:SourceArn": `arn:aws:logs:us-east-1:${stack.account}:delivery-source:*` },
        },
      }),
    );

    const count = new nodejs.NodejsFunction(this, "ServerArrivalsFunction", {
      ...fnBase,
      entry: join(__dirname, "../../lambda/serverArrivals.ts"),
      memorySize: 1024,
      timeout: cdk.Duration.minutes(5),
      environment: { ...env, SERVER_LOGS_BUCKET: bucketName },
      logGroup: new logs.LogGroup(this, "ServerArrivalsLogGroup", { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    bucket.grantRead(count, `${SERVER_LOG_PREFIX}*`);
    // Its own rows only, not the visitors' events beside them.
    count.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [this.productEvents.tableArn],
        conditions: { "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["tally:arrivals"] } },
      }),
    );
    const role = new iam.Role(this, "ServerArrivalsSchedulerRole", { assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com") });
    count.grantInvoke(role);
    new scheduler.CfnSchedule(this, "ServerArrivalsSchedule", {
      name: `${props.prefix}-ServerArrivals`,
      scheduleExpression: "cron(40 0/3 * * ? *)",
      flexibleTimeWindow: { mode: "OFF" },
      state: "ENABLED",
      target: { arn: count.functionArn, roleArn: role.roleArn },
    });
    const failed = new cloudwatch.Alarm(this, "ServerArrivalsFailed", {
      alarmDescription: "Counting arrivals from the server logs fails (see the ServerArrivalsFunction logs).",
      metric: count.metricErrors({ period: cdk.Duration.hours(3) }),
      threshold: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    failed.addAlarmAction(new cwActions.SnsAction(props.alarmTopic));
    return bucketName;
  }

  /**
   * The web Lambda: sends to the queue (client and server errors), writes and reads product
   * events, and reads and updates error groups for the MCP tools.
   */
  grantRequestHandler(fn: lambda.Function, prefix: string): void {
    fn.addEnvironment("OBSERVABILITY_PREFIX", prefix);
    fn.addEnvironment("OBSERVABILITY_BUCKET", this.bucket.bucketName);
    this.queue.grantSendMessages(fn);
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["sqs:GetQueueUrl"], resources: [this.queue.queueArn] }));
    this.productEvents.grantReadWriteData(fn);
    for (const t of this.errorTables) t.grantReadWriteData(fn);
    // Session recordings (server/replay): stored by POST /api/replay, read by /admin/replays and the MCP tools.
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:PutObject", "s3:GetObject"], resources: [this.bucket.arnForObjects("replays/*")] }));
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:ListBucket"], resources: [this.bucket.bucketArn], conditions: { StringLike: { "s3:prefix": "replays/*" } } }));
  }
}
