import type { Memory } from './types';
import { cosineSimilarity } from './database';

/**
 * Estimate token count for a piece of text.
 * Uses heuristic: ~4 chars per token (close enough for English text).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * De-duplicate scored memories by cosine similarity on their embeddings.
 * Keeps the first (highest-scored) memory when a near-duplicate is found.
 */
export function deduplicateMemories(
  scored: { memory: Memory; score: number }[],
  threshold: number = 0.92
): { memory: Memory; score: number }[] {
  const kept: { memory: Memory; score: number }[] = [];
  for (const item of scored) {
    const isDup = kept.some(
      k => cosineSimilarity(k.memory.embedding, item.memory.embedding) > threshold
    );
    if (!isDup) kept.push(item);
  }
  return kept;
}

/**
 * Greedily select memories that fit within a token budget.
 * Memories are assumed sorted by score descending.
 * If a single memory exceeds the remaining budget it is skipped (try the next smaller one).
 */
export function selectWithinBudget(
  scored: { memory: Memory; score: number }[],
  budget: number
): { memory: Memory; score: number }[] {
  const selected: { memory: Memory; score: number }[] = [];
  let used = 0;
  for (const item of scored) {
    const cost = estimateTokens(item.memory.content);
    if (used + cost > budget) continue; // skip — try next (may be shorter)
    selected.push(item);
    used += cost;
  }
  return selected;
}
