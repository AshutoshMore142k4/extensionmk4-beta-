/**
 * Semantic Compaction (Memory GC) — periodic garbage collection that:
 * 1. Merges near-duplicate memories into one
 * 2. Removes memories that contradict newer ones
 * 3. Demotes low-value memories (never recalled, very old)
 *
 * Runs on-demand via command or can be scheduled.
 */
import * as vscode from 'vscode';
import { getAllMemories, markOutdated, deleteMemory, cosineSimilarity, insertMemory, updateImportance } from './database';
import { autoTag } from './autoTag';
import type { MemoryStore, Memory } from './types';

const NEAR_DUPLICATE_THRESHOLD = 0.90;
const CONTRADICTION_THRESHOLD = 0.85;
const STALE_DAYS = 90; // memories older than this with 0 recalls are candidates for demotion

export interface CompactionResult {
  merged: number;
  contradictionsResolved: number;
  demoted: number;
  totalBefore: number;
  totalAfter: number;
}

/**
 * Run a compaction pass on the memory store.
 *
 * @param dryRun - if true, compute what would be changed without making changes
 */
export function compactMemories(store: MemoryStore, dryRun = false): CompactionResult {
  const memories = getAllMemories(store).filter(m => m.isLatest);
  const result: CompactionResult = {
    merged: 0,
    contradictionsResolved: 0,
    demoted: 0,
    totalBefore: memories.length,
    totalAfter: memories.length,
  };

  if (memories.length < 2) return result;

  const toRemove = new Set<number>();
  const processed = new Set<number>();

  // --- Pass 1: Merge near-duplicates ---
  for (let i = 0; i < memories.length; i++) {
    if (processed.has(memories[i].id) || memories[i].embedding.length === 0) continue;

    const cluster: Memory[] = [memories[i]];

    for (let j = i + 1; j < memories.length; j++) {
      if (processed.has(memories[j].id) || memories[j].embedding.length === 0) continue;

      const sim = cosineSimilarity(memories[i].embedding, memories[j].embedding);
      if (sim >= NEAR_DUPLICATE_THRESHOLD) {
        cluster.push(memories[j]);
      }
    }

    if (cluster.length > 1) {
      // Keep the one with highest importance + recallCount, mark others outdated
      cluster.sort((a, b) => {
        const scoreA = (a.importance ?? 5) * 2 + a.recallCount;
        const scoreB = (b.importance ?? 5) * 2 + b.recallCount;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });

      const keeper = cluster[0];
      for (let k = 1; k < cluster.length; k++) {
        toRemove.add(cluster[k].id);
        processed.add(cluster[k].id);
        result.merged++;
      }
      processed.add(keeper.id);
    }
  }

  // --- Pass 2: Auto-resolve contradictions (newer wins) ---
  for (let i = 0; i < memories.length; i++) {
    if (toRemove.has(memories[i].id) || memories[i].embedding.length === 0) continue;

    for (let j = i + 1; j < memories.length; j++) {
      if (toRemove.has(memories[j].id) || memories[j].embedding.length === 0) continue;

      const sim = cosineSimilarity(memories[i].embedding, memories[j].embedding);
      if (sim >= CONTRADICTION_THRESHOLD && sim < NEAR_DUPLICATE_THRESHOLD) {
        // They're contradicting (high similarity but not duplicate) — keep newer
        const older = new Date(memories[i].createdAt) < new Date(memories[j].createdAt)
          ? memories[i] : memories[j];
        toRemove.add(older.id);
        result.contradictionsResolved++;
      }
    }
  }

  // --- Pass 3: Demote stale memories ---
  const now = Date.now();
  const staleCutoff = now - STALE_DAYS * 24 * 60 * 60 * 1000;

  for (const m of memories) {
    if (toRemove.has(m.id)) continue;
    const createdMs = new Date(m.createdAt).getTime();
    if (
      createdMs < staleCutoff &&
      m.recallCount === 0 &&
      (m.importance ?? 5) <= 4 &&
      !m.tags.includes('#anti-pattern') &&
      !m.tags.includes('#team')
    ) {
      toRemove.add(m.id);
      result.demoted++;
    }
  }

  // --- Apply changes ---
  if (!dryRun) {
    for (const id of toRemove) {
      markOutdated(store, id);
    }
  }

  result.totalAfter = result.totalBefore - toRemove.size;
  return result;
}

/**
 * Run compaction interactively with a progress notification.
 */
export async function compactInteractively(store: MemoryStore, onChanged: () => void): Promise<void> {
  // First do a dry run to show what would happen
  const preview = compactMemories(store, true);

  if (preview.merged === 0 && preview.contradictionsResolved === 0 && preview.demoted === 0) {
    vscode.window.showInformationMessage('Memory store is clean — nothing to compact.');
    return;
  }

  const totalActions = preview.merged + preview.contradictionsResolved + preview.demoted;
  const confirm = await vscode.window.showWarningMessage(
    `Compaction will affect ${totalActions} memories:\n` +
    `• ${preview.merged} near-duplicates merged\n` +
    `• ${preview.contradictionsResolved} contradictions resolved\n` +
    `• ${preview.demoted} stale memories demoted\n\n` +
    `(${preview.totalBefore} → ${preview.totalAfter} active memories)`,
    { modal: true },
    'Compact'
  );

  if (confirm !== 'Compact') return;

  const result = compactMemories(store, false);
  onChanged();

  vscode.window.showInformationMessage(
    `Compaction complete: ${result.merged} merged, ${result.contradictionsResolved} contradictions resolved, ${result.demoted} stale demoted. ` +
    `${result.totalBefore} → ${result.totalAfter} memories.`
  );
}
