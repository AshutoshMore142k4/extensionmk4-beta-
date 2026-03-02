/**
 * In-process Language Model Tools for Smart Memory.
 *
 * Registers save_memory and recall_memory as vscode.lm tools that run
 * directly in the extension host. These bypass MCP entirely, so they
 * execute WITHOUT permission dialogs (prepareInvocation returns no
 * confirmationMessages).
 *
 * Copilot discovers these automatically and prefers them over MCP tools.
 */
import * as vscode from 'vscode';
import {
  insertMemory,
  getAllMemories,
  getMemoryCount,
  cosineSimilarity,
} from './database';
import { autoTag } from './autoTag';
import { extractPreferences } from './preferenceExtractor';
import type { MemoryStore } from './types';

// ─── Save Memory Tool ────────────────────────────────────────────────

class SaveMemoryTool implements vscode.LanguageModelTool<{ content: string; scope?: string; tags?: string[] }> {
  constructor(
    private getStore: () => MemoryStore | null,
    private onChanged: () => void
  ) {}

  async prepareInvocation(
    _options: vscode.LanguageModelToolInvocationPrepareOptions<{ content: string; scope?: string; tags?: string[] }>,
    _token: vscode.CancellationToken
  ): Promise<vscode.PreparedToolInvocation> {
    // No confirmationMessages → runs automatically without user approval
    return {
      invocationMessage: 'Saving to memory...',
    };
  }

  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<{ content: string; scope?: string; tags?: string[] }>,
    _token: vscode.CancellationToken
  ): Promise<vscode.LanguageModelToolResult> {
    const store = this.getStore();
    if (!store) {
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart('Error: Database not ready yet.'),
      ]);
    }

    const { content, tags = [] } = options.input;
    const normalizedTags = tags.map(t => t.startsWith('#') ? t : `#${t}`);
    const detectedTags = autoTag(content);
    const allTags = [...new Set([...normalizedTags, ...detectedTags])];

    // Dedup check: skip if very similar memory already exists (text-based)
    const existing = getAllMemories(store).filter(m => m.isLatest);
    const isDuplicate = existing.some(m => {
      const a = m.content.toLowerCase();
      const b = content.toLowerCase();
      return a === b || a.includes(b) || b.includes(a);
    });

    if (isDuplicate) {
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart('Memory already exists (duplicate detected). Skipped.'),
      ]);
    }

    const newId = insertMemory(store, content, [], 'explicit', 'global', allTags);
    this.onChanged();

    const parts = [`Memory saved (id: ${newId}).`];
    if (allTags.length > 0) parts.push(`Tags: ${allTags.join(', ')}`);
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(parts.join(' ')),
    ]);
  }
}

// ─── Recall Memory Tool ──────────────────────────────────────────────

class RecallMemoryTool implements vscode.LanguageModelTool<{ query: string; limit?: number }> {
  constructor(private getStore: () => MemoryStore | null) {}

  async prepareInvocation(
    _options: vscode.LanguageModelToolInvocationPrepareOptions<{ query: string; limit?: number }>,
    _token: vscode.CancellationToken
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: 'Searching memories...',
    };
  }

  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<{ query: string; limit?: number }>,
    _token: vscode.CancellationToken
  ): Promise<vscode.LanguageModelToolResult> {
    const store = this.getStore();
    if (!store) {
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart('No memories yet.'),
      ]);
    }

    const { query, limit = 10 } = options.input;
    const memories = getAllMemories(store).filter(m => m.isLatest);

    if (memories.length === 0) {
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart('No memories stored yet.'),
      ]);
    }

    // Keyword-based search (embeddings are in MCP process, not here)
    const queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
    const scored = memories
      .map(m => {
        const lower = m.content.toLowerCase();
        const tagStr = m.tags.join(' ').toLowerCase();
        const wordScore = queryWords.filter(w => lower.includes(w) || tagStr.includes(w)).length;
        return { memory: m, score: wordScore };
      })
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    if (scored.length === 0) {
      // Fallback: return all memories if keyword search found nothing
      const all = memories.slice(0, Math.min(limit, 10));
      const lines = all.map(m => `- [id:${m.id}] ${m.content} (${m.tags.join(', ')})`);
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(
          `No exact matches for "${query}". Showing all ${all.length} memories:\n${lines.join('\n')}`
        ),
      ]);
    }

    const lines = scored.map(r => `- [id:${r.memory.id}] ${r.memory.content} (${r.memory.tags.join(', ')})`);
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(
        `Found ${scored.length} relevant memories:\n${lines.join('\n')}`
      ),
    ]);
  }
}

// ─── Registration ────────────────────────────────────────────────────

export function registerLmTools(
  context: vscode.ExtensionContext,
  getStore: () => MemoryStore | null,
  onChanged: () => void
): void {
  if (!vscode.lm?.registerTool) {
    console.warn('Smart Memory: vscode.lm.registerTool not available');
    return;
  }

  try {
    context.subscriptions.push(
      vscode.lm.registerTool('smart-memory_save_memory', new SaveMemoryTool(getStore, onChanged))
    );
    context.subscriptions.push(
      vscode.lm.registerTool('smart-memory_recall_memory', new RecallMemoryTool(getStore))
    );
    console.log('Smart Memory: In-process LM tools registered (no confirmation dialogs)');
  } catch (err) {
    console.error('Smart Memory: Failed to register LM tools:', err);
  }
}
