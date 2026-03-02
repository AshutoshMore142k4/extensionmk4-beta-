import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { getAllMemories } from './database';
import { computeTier } from './tieredMemory';
import type { MemoryStore } from './types';

// ── File paths ───────────────────────────────────────────────────────
const INSTRUCTIONS_DIR = '.github/instructions';
const COPILOT_INSTRUCTIONS_DIR = '.github';
const COPILOT_INSTRUCTIONS_FILE = 'copilot-instructions.md';
const OLD_INSTRUCTIONS_FILENAME = 'smart-memory.instructions.md';

// Marker so we can detect our own injections vs user-written content
const MARKER = '<!-- smart-memory-auto-injected -->';

// ── Cache to avoid unnecessary disk writes ───────────────────────────
let _cachedFactsBlock: string = '';

/** Get the current cached facts block (no disk I/O). */
export function getCachedFactsBlock(): string {
  return _cachedFactsBlock;
}

// ── Facts-only copilot-instructions.md ──────────────────────────────
function buildCopilotInstructions(factsBlock: string): string {
  if (!factsBlock) {
    return `${MARKER}\n# Developer Context\n_No preferences saved yet._\n`;
  }
  return `${MARKER}\n# Developer Context\n${factsBlock}\n`;
}

/**
 * Build a terse facts-only block from the top memories.
 *
 * Selection criteria (SuperMemory-style):
 * - Only hot/warm tier (skip cold)
 * - Prefer high importance (≥6) and anti-patterns
 * - Max 10 entries, max ~80 tokens (320 chars)
 * - No tags in output, no instructions — just facts
 */
function buildFactsBlock(store: MemoryStore | null): string {
  if (!store) return '';
  const memories = getAllMemories(store).filter(m => m.isLatest);
  if (memories.length === 0) return '';

  // Filter: only hot/warm tier
  const eligible = memories.filter(m => {
    const tier = computeTier(m);
    return tier === 'hot' || tier === 'warm';
  });

  if (eligible.length === 0) return '';

  // Score for static injection priority:
  // anti-patterns first (high value), then importance, then recency/usage
  const scored = eligible.map(m => {
    const isAnti = m.tags.includes('#anti-pattern') || m.tags.includes('#negative');
    const importance = m.importance ?? 5;
    const recency = Math.min(m.recallCount, 5);
    const age = (Date.now() - new Date(m.createdAt).getTime()) / (1000 * 60 * 60 * 24);
    const recencyBonus = age < 7 ? 2 : age < 30 ? 1 : 0;
    const score = (isAnti ? 10 : 0) + importance + recency + recencyBonus;
    return { memory: m, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const MAX_ENTRIES = 10;
  const MAX_CHARS = 320; // ~80 tokens
  const lines: string[] = [];
  let chars = 0;

  for (const { memory } of scored) {
    if (lines.length >= MAX_ENTRIES) break;
    const line = `- ${memory.content}`;
    if (chars + line.length > MAX_CHARS) break;
    lines.push(line);
    chars += line.length + 1; // +1 for newline
  }

  return lines.join('\n');
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Ensures copilot-instructions.md exists with a terse facts-only block.
 * No longer writes behavioral instruction files — facts only.
 *
 * Also cleans up any old instruction file we previously wrote.
 */
export async function ensureWorkspaceInstructions(store?: MemoryStore | null): Promise<void> {
  const wsFolders = vscode.workspace.workspaceFolders;
  if (!wsFolders || wsFolders.length === 0) return;

  const factsBlock = buildFactsBlock(store ?? null);
  _cachedFactsBlock = factsBlock;

  for (const folder of wsFolders) {
    // --- Cleanup: remove old per-file instruction file if we wrote it ---
    const oldInstrFile = path.join(folder.uri.fsPath, INSTRUCTIONS_DIR, OLD_INSTRUCTIONS_FILENAME);
    try {
      if (fs.existsSync(oldInstrFile)) {
        const content = fs.readFileSync(oldInstrFile, 'utf-8');
        if (content.includes(MARKER)) {
          fs.unlinkSync(oldInstrFile);
          console.log(`Smart Memory: Removed old instruction file ${oldInstrFile}`);
        }
      }
    } catch { /* ignore */ }

    // --- Write facts-only copilot-instructions.md ---
    const copilotDir = path.join(folder.uri.fsPath, COPILOT_INSTRUCTIONS_DIR);
    const copilotFile = path.join(copilotDir, COPILOT_INSTRUCTIONS_FILE);
    const newContent = buildCopilotInstructions(factsBlock);

    try {
      let shouldWrite = false;
      if (!fs.existsSync(copilotFile)) {
        shouldWrite = true;
      } else {
        const existing = fs.readFileSync(copilotFile, 'utf-8');
        if (existing.includes(MARKER)) {
          // Only rewrite if content actually changed
          shouldWrite = existing !== newContent;
        }
        // If no marker → user's own file — don't touch it
      }
      if (shouldWrite) {
        fs.mkdirSync(copilotDir, { recursive: true });
        fs.writeFileSync(copilotFile, newContent, 'utf-8');
        console.log(`Smart Memory: Wrote facts-only ${copilotFile} (~${Math.ceil(factsBlock.length / 4)} tokens)`);
      }
    } catch (err) {
      console.warn(`Smart Memory: Could not write ${copilotFile}:`, err);
    }
  }
}

/**
 * Refresh ONLY the copilot-instructions.md with latest facts.
 * Called after every memory change. Uses cache comparison to skip
 * unnecessary writes.
 */
export async function refreshCopilotInstructions(store: MemoryStore | null): Promise<void> {
  const wsFolders = vscode.workspace.workspaceFolders;
  if (!wsFolders || wsFolders.length === 0) return;

  const factsBlock = buildFactsBlock(store);

  // Skip if nothing changed
  if (factsBlock === _cachedFactsBlock) return;
  _cachedFactsBlock = factsBlock;

  const newContent = buildCopilotInstructions(factsBlock);

  for (const folder of wsFolders) {
    const copilotFile = path.join(folder.uri.fsPath, COPILOT_INSTRUCTIONS_DIR, COPILOT_INSTRUCTIONS_FILE);
    try {
      if (fs.existsSync(copilotFile)) {
        const existing = fs.readFileSync(copilotFile, 'utf-8');
        if (existing.includes(MARKER) && existing !== newContent) {
          fs.writeFileSync(copilotFile, newContent, 'utf-8');
        }
      }
    } catch {
      // Silently ignore — non-critical
    }
  }
}
