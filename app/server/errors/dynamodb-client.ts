import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

let documentClient: DynamoDBDocumentClient | null = null;

export function getDynamoDbDocumentClient(): DynamoDBDocumentClient {
  if (!documentClient) {
    // Use eu-central-1 region (matches CDK deployment region)
    // This ensures we connect to the correct region where the tables are deployed
    const region = process.env.AWS_REGION || 'eu-central-1';
    const baseClient = new DynamoDBClient({ region });
    documentClient = DynamoDBDocumentClient.from(baseClient, {
      marshallOptions: {
        removeUndefinedValues: true,
        convertClassInstanceToMap: true,
      },
    });
  }

  return documentClient;
}


