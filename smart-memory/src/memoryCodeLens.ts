/**
 * Memory CodeLens Provider — surfaces relevant memories as CodeLens hints
 * directly in the editor, above functions, classes, and imports.
 *
 * When a user opens a file, this provider checks if any memories reference
 * the file, module, or technologies used in it, and shows them inline.
 */
import * as vscode from 'vscode';
import * as path from 'path';
import { getAllMemories, getMemoriesByScope } from './database';
import { loadTeamMemories } from './teamMemory';
import type { Memory, MemoryStore } from './types';

const MAX_LENSES_PER_FILE = 5;

export class MemoryCodeLensProvider implements vscode.CodeLensProvider {
  private _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChange.event;

  constructor(private getStore: () => MemoryStore | null) {}

  refresh(): void {
    this._onDidChange.fire();
  }

  provideCodeLenses(
    document: vscode.TextDocument,
    _token: vscode.CancellationToken
  ): vscode.CodeLens[] {
    const store = this.getStore();
    if (!store) return [];

    const filePath = document.uri.fsPath;
    const fileName = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const firstLines = document.getText(new vscode.Range(0, 0, Math.min(document.lineCount, 30), 0));

    // Collect all memories (personal + team)
    const personal = getAllMemories(store).filter(m => m.isLatest);
    const team = loadTeamMemories();
    const all = [...team, ...personal];

    // Build a set of keywords from the file context
    const keywords = new Set<string>();

    // File name and extension -> technology keywords
    keywords.add(fileName.toLowerCase());
    const techMap: Record<string, string[]> = {
      '.ts': ['typescript', 'ts'],
      '.tsx': ['typescript', 'tsx', 'react'],
      '.js': ['javascript', 'js'],
      '.jsx': ['javascript', 'jsx', 'react'],
      '.py': ['python'],
      '.rs': ['rust'],
      '.go': ['go', 'golang'],
      '.css': ['css', 'styling'],
      '.scss': ['scss', 'styling', 'sass'],
      '.vue': ['vue'],
    };
    for (const kw of techMap[ext] ?? []) keywords.add(kw);

    // Extract imports/module names from first 30 lines
    const importMatches = firstLines.matchAll(/(?:import|require|from)\s+['"]([^'"]+)['"]/g);
    for (const match of importMatches) {
      const mod = match[1].replace(/^[@./]+/, '').split('/')[0];
      if (mod.length > 1) keywords.add(mod.toLowerCase());
    }

    // Check if memory references this specific file
    const relPath = vscode.workspace.asRelativePath(filePath).toLowerCase();

    // Score memories against file context
    const scored = all.map(m => {
      const lower = m.content.toLowerCase();
      const tagStr = m.tags.join(' ').toLowerCase();
      let score = 0;

      // Direct file reference (strongest signal)
      if (m.source?.file && relPath.includes(m.source.file.toLowerCase())) score += 10;
      if (lower.includes(fileName.toLowerCase().replace(ext, ''))) score += 5;

      // Keyword overlap
      for (const kw of keywords) {
        if (lower.includes(kw)) score += 2;
        if (tagStr.includes(kw)) score += 1;
      }

      // Anti-pattern memories get a boost (important to show warnings)
      if (m.tags.includes('#anti-pattern') || m.tags.includes('#negative')) score += 2;

      // Importance boost
      score += (m.importance ?? 5) / 5;

      return { memory: m, score };
    })
    .filter(r => r.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_LENSES_PER_FILE);

    if (scored.length === 0) return [];

    // Place CodeLens at line 0 (top of file)
    return scored.map(({ memory }) => {
      const isWarning = memory.tags.includes('#anti-pattern') || memory.tags.includes('#negative');
      const icon = isWarning ? '⚠️' : memory.tags.includes('#team') ? '👥' : '🧠';
      const truncated = memory.content.length > 80
        ? memory.content.substring(0, 77) + '...'
        : memory.content;

      return new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
        title: `${icon} ${truncated}`,
        command: 'smart-memory.searchMemories',
        tooltip: `Smart Memory: ${memory.content}`,
      });
    });
  }
}
