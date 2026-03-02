/**
 * Mistake Detector — watches file saves and warns when current work
 * resembles a past production failure.
 *
 * Runs in the extension host process.  Uses keyword overlap (no embeddings)
 * so it stays lightweight and never blocks the UI.  The MCP-side
 * `check_past_failures` tool provides deeper embedding-based search.
 */

import * as vscode from 'vscode';
import { reloadDb, initDb } from './database';
import type { Memory, MemoryStore } from './types';

/** Minimum milliseconds between alerts for the same file. */
const DEBOUNCE_MS = 60_000;

/** Minimum overlapping keywords to trigger a warning. */
const MATCH_THRESHOLD = 3;

/** Minimum word length to consider as a keyword. */
const MIN_WORD_LENGTH = 4;

/** Common words to ignore (code-related stop words). */
const STOP_WORDS = new Set([
  // English
  'this', 'that', 'with', 'from', 'have', 'been', 'will', 'would', 'could',
  'should', 'about', 'their', 'there', 'which', 'when', 'what', 'your',
  'some', 'them', 'than', 'each', 'make', 'just', 'also', 'into', 'only',
  'other', 'such', 'more', 'very', 'does', 'done', 'else', 'here', 'much',
  'most', 'over', 'same', 'then', 'these',
  // Code
  'const', 'function', 'return', 'import', 'export', 'class', 'interface',
  'type', 'string', 'number', 'boolean', 'void', 'null', 'undefined',
  'true', 'false', 'async', 'await', 'require', 'module',
]);

export class MistakeDetector implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private lastAlertTime = new Map<string, number>();

  constructor(private onShowMemory?: (memoryId: number) => void) {
    const listener = vscode.workspace.onDidSaveTextDocument((doc) =>
      this.onFileSave(doc)
    );
    this.disposables.push(listener);
    console.log('Smart Memory: MistakeDetector active');
  }

  /* ------------------------------------------------------------------ */

  /** Extract meaningful keywords from text. */
  private extractKeywords(text: string): Set<string> {
    const words = text.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || [];
    return new Set(words.filter((w) => w.length >= MIN_WORD_LENGTH && !STOP_WORDS.has(w)));
  }

  /** Return latest memories tagged #production-failure. */
  private getFailureMemories(store: MemoryStore): Memory[] {
    return store.memories.filter(
      (m) => m.isLatest && m.tags.includes('#production-failure')
    );
  }

  /* ------------------------------------------------------------------ */

  private async onFileSave(doc: vscode.TextDocument): Promise<void> {
    try {
      // Skip non-file schemes (e.g. untitled, git)
      if (doc.uri.scheme !== 'file') return;

      // Check setting
      const config = vscode.workspace.getConfiguration('smart-memory');
      if (!config.get<boolean>('github.enabled', true)) return;

      // Debounce per file path
      const filePath = doc.uri.fsPath;
      const now = Date.now();
      const lastAlert = this.lastAlertTime.get(filePath) || 0;
      if (now - lastAlert < DEBOUNCE_MS) return;

      // Load latest store
      const store = reloadDb() || (await initDb());
      const failureMemories = this.getFailureMemories(store);
      if (failureMemories.length === 0) return;

      // Build context: file name + first 500 chars of content
      const fileContent = doc.getText();
      const contextSnippet = fileContent.substring(0, 500);
      const fileName = filePath.split(/[/\\]/).pop() || '';
      const fullContext = `${fileName} ${contextSnippet}`;

      // Keywords from file context
      const contextKeywords = this.extractKeywords(fullContext);
      if (contextKeywords.size === 0) return;

      // Find best matching failure memory
      let bestMatch: { memory: Memory; matchCount: number } | null = null;

      for (const mem of failureMemories) {
        const memKeywords = this.extractKeywords(mem.content);
        let matchCount = 0;
        for (const kw of memKeywords) {
          if (contextKeywords.has(kw)) matchCount++;
        }
        if (matchCount >= MATCH_THRESHOLD) {
          if (!bestMatch || matchCount > bestMatch.matchCount) {
            bestMatch = { memory: mem, matchCount };
          }
        }
      }

      if (!bestMatch) return;

      // Record alert time (debounce)
      this.lastAlertTime.set(filePath, now);

      // Truncate for display
      const snippet =
        bestMatch.memory.content.length > 80
          ? bestMatch.memory.content.substring(0, 77) + '...'
          : bestMatch.memory.content;

      const action = await vscode.window.showWarningMessage(
        `⚠️ Smart Memory: This looks similar to a past issue — "${snippet}"`,
        'Dismiss',
        'Show Memory'
      );

      if (action === 'Show Memory') {
        this.onShowMemory?.(bestMatch.memory.id);
      }
    } catch (e) {
      console.error('Smart Memory: MistakeDetector error:', e);
    }
  }

  /* ------------------------------------------------------------------ */

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.lastAlertTime.clear();
  }
}
