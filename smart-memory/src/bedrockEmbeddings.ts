/**
 * Amazon Bedrock Titan Text Embeddings v2 — optional cloud embedding provider.
 *
 * Uses `amazon.titan-embed-text-v2:0` via the AWS SDK.
 * Free Tier: 1M tokens/month.
 *
 * Credentials are read from process.env (injected by awsCredentials.ts
 * in the extension host, or passed as env vars to the MCP server process).
 */

import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';

/** Titan v2 embedding dimension (we request 512 for quality/size balance) */
export const BEDROCK_EMBEDDING_DIM = 512;

let client: BedrockRuntimeClient | null = null;

function getClient(): BedrockRuntimeClient {
  if (!client) {
    const region = process.env.AWS_REGION || 'us-east-1';
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID || '';
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY || '';

    if (!accessKeyId || !secretAccessKey) {
      throw new Error(
        'AWS credentials not configured. Run "Smart Memory: Configure AWS Bedrock" to set them up.'
      );
    }

    client = new BedrockRuntimeClient({
      region,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }
  return client;
}

/**
 * Reset the cached client (call after credentials change).
 */
export function resetBedrockClient(): void {
  client = null;
}

/**
 * Generate a 512-dim embedding using Amazon Bedrock Titan Text Embeddings v2.
 */
export async function getBedrockEmbedding(text: string): Promise<number[]> {
  const command = new InvokeModelCommand({
    modelId: 'amazon.titan-embed-text-v2:0',
    contentType: 'application/json',
    accept: 'application/json',
    body: JSON.stringify({
      inputText: text,
      dimensions: BEDROCK_EMBEDDING_DIM,
      normalize: true,
    }),
  });

  const response = await getClient().send(command);
  const body = JSON.parse(new TextDecoder().decode(response.body));
  return body.embedding as number[];
}
