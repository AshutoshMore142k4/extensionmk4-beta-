import type { Memory } from './types';

export type MemoryTier = 'hot' | 'warm' | 'cold';

/**
 * Classify a memory into a tier based on recall frequency and age.
 *
 * | Tier | Criteria |
 * |------|----------|
 * | hot  | recallCount ≥ 3  OR  created within last 7 days |
 * | warm | recallCount ≥ 1  OR  created within last 30 days |
 * | cold | recallCount === 0 AND created > 30 days ago |
 */
export function computeTier(memory: Memory): MemoryTier {
  const ageMs = Date.now() - new Date(memory.createdAt).getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);

  if (memory.recallCount >= 3 || ageDays <= 7) return 'hot';
  if (memory.recallCount >= 1 || ageDays <= 30) return 'warm';
  return 'cold';
}

/** Score multiplier applied to cosine similarity during recall. */
export function tierMultiplier(tier: MemoryTier): number {
  switch (tier) {
    case 'hot': return 1.0;
    case 'warm': return 0.9;
    case 'cold': return 0.7;
  }
}

/** Emoji indicator used in tree view and output formatting. */
export function tierIcon(tier: MemoryTier): string {
  switch (tier) {
    case 'hot': return '🔥';
    case 'warm': return '🔶';
    case 'cold': return '❄️';
  }
}
