import { pipeline, env, type FeatureExtractionPipeline } from '@huggingface/transformers';
import * as path from 'path';
import * as os from 'os';
import { getBedrockEmbedding, BEDROCK_EMBEDDING_DIM } from './bedrockEmbeddings';

// Cache models in the smart-memory data directory
env.cacheDir = path.join(os.homedir(), '.smart-memory', 'models');

const MODEL_NAME = 'Xenova/all-MiniLM-L6-v2';
const LOCAL_EMBEDDING_DIM = 384;

let extractor: FeatureExtractionPipeline | null = null;

/* ---- Local embedding (default) ---- */

async function initLocalEmbeddings(): Promise<void> {
  if (extractor) return;
  console.error('Smart Memory: Loading embedding model (first run downloads ~23MB)...');
  extractor = await pipeline('feature-extraction', MODEL_NAME, {
    dtype: 'q8',
  }) as FeatureExtractionPipeline;
  console.error('Smart Memory: Embedding model ready.');
}

async function getLocalEmbedding(text: string): Promise<number[]> {
  if (!extractor) await initLocalEmbeddings();
  const output = await extractor!(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data as Float32Array);
}

/* ---- Provider router ---- */

function getProvider(): 'local' | 'bedrock' {
  return (process.env.SMART_MEMORY_PROVIDER as 'local' | 'bedrock') || 'local';
}

/**
 * Generate an embedding using the configured provider.
 * - "local" (default): Xenova/all-MiniLM-L6-v2, 384-dim
 * - "bedrock": Amazon Titan Text Embeddings v2, 512-dim
 */
export async function getEmbedding(text: string): Promise<number[]> {
  if (getProvider() === 'bedrock') {
    return getBedrockEmbedding(text);
  }
  return getLocalEmbedding(text);
}

/**
 * Initialize the embedding engine (only needed for local; bedrock is stateless).
 */
export async function initEmbeddings(): Promise<void> {
  if (getProvider() === 'local') {
    await initLocalEmbeddings();
  }
}

/**
 * Return the embedding dimension for the current provider.
 */
export function getEmbeddingDimension(): number {
  return getProvider() === 'bedrock' ? BEDROCK_EMBEDDING_DIM : LOCAL_EMBEDDING_DIM;
}

/**
 * Return the name of the current provider for display.
 */
export function getProviderName(): string {
  return getProvider() === 'bedrock' ? 'Amazon Bedrock Titan v2' : 'Local (MiniLM-L6-v2)';
}
