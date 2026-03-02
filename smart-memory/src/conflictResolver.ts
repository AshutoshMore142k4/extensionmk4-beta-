/**
 * Memory Conflict Resolver — detects and helps resolve contradictory memories.
 *
 * Provides a QuickPick-based UI for conflict resolution when contradictions
 * are detected, instead of silently marking old memories as outdated.
 */
import * as vscode from 'vscode';
import { getAllMemories, markOutdated, deleteMemory, cosineSimilarity } from './database';
import type { MemoryStore, Memory } from './types';

export interface Conflict {
  newer: Memory;
  older: Memory;
  similarity: number;
}

const CONTRADICTION_THRESHOLD = 0.80;

/**
 * Scan all latest memories and find pairs that likely contradict each other.
 * Uses content similarity + anti-pattern detection.
 */
export function detectConflicts(store: MemoryStore): Conflict[] {
  const memories = getAllMemories(store).filter(m => m.isLatest && m.embedding.length > 0);
  const conflicts: Conflict[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < memories.length; i++) {
    for (let j = i + 1; j < memories.length; j++) {
      const sim = cosineSimilarity(memories[i].embedding, memories[j].embedding);
      if (sim >= CONTRADICTION_THRESHOLD) {
        const key = `${Math.min(memories[i].id, memories[j].id)}-${Math.max(memories[i].id, memories[j].id)}`;
        if (seen.has(key)) continue;
        seen.add(key);

        // Newer memory is the one with the later creation date
        const [newer, older] = new Date(memories[i].createdAt) > new Date(memories[j].createdAt)
          ? [memories[i], memories[j]]
          : [memories[j], memories[i]];

        conflicts.push({ newer, older, similarity: sim });
      }
    }
  }

  return conflicts.sort((a, b) => b.similarity - a.similarity);
}

/**
 * Show a QuickPick menu letting the user resolve each conflict.
 */
export async function resolveConflictsInteractively(
  store: MemoryStore,
  onChanged: () => void
): Promise<number> {
  const conflicts = detectConflicts(store);

  if (conflicts.length === 0) {
    vscode.window.showInformationMessage('No memory conflicts detected.');
    return 0;
  }

  let resolved = 0;

  for (const conflict of conflicts) {
    // Check if both memories still exist and are latest (might have been resolved in an earlier step)
    const newerStillExists = store.memories.find(m => m.id === conflict.newer.id && m.isLatest);
    const olderStillExists = store.memories.find(m => m.id === conflict.older.id && m.isLatest);
    if (!newerStillExists || !olderStillExists) continue;

    const similarity = Math.round(conflict.similarity * 100);
    const choice = await vscode.window.showQuickPick(
      [
        {
          label: `$(check) Keep newer: "${truncate(conflict.newer.content, 60)}"`,
          description: `Created ${formatDate(conflict.newer.createdAt)}`,
          action: 'keep-newer' as const,
        },
        {
          label: `$(check) Keep older: "${truncate(conflict.older.content, 60)}"`,
          description: `Created ${formatDate(conflict.older.createdAt)}`,
          action: 'keep-older' as const,
        },
        {
          label: '$(trash) Delete both',
          description: 'Remove both conflicting memories',
          action: 'delete-both' as const,
        },
        {
          label: '$(dash) Keep both',
          description: 'These are not actually conflicting — keep both',
          action: 'keep-both' as const,
        },
        {
          label: '$(close) Stop resolving',
          description: 'Skip remaining conflicts',
          action: 'stop' as const,
        },
      ],
      {
        title: `Memory Conflict (${similarity}% similar) — ${conflicts.length - resolved} remaining`,
        placeHolder: 'Choose which memory to keep',
      }
    );

    if (!choice || choice.action === 'stop') break;

    switch (choice.action) {
      case 'keep-newer':
        markOutdated(store, conflict.older.id);
        resolved++;
        break;
      case 'keep-older':
        markOutdated(store, conflict.newer.id);
        resolved++;
        break;
      case 'delete-both':
        deleteMemory(store, conflict.newer.id);
        deleteMemory(store, conflict.older.id);
        resolved++;
        break;
      case 'keep-both':
        // No action needed — user says they're fine
        resolved++;
        break;
    }
  }

  if (resolved > 0) {
    onChanged();
    vscode.window.showInformationMessage(`Resolved ${resolved} memory conflict(s).`);
  }

  return resolved;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.substring(0, max - 3) + '...' : s;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}
