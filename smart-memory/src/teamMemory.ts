/**
 * Team Memory Layer — read-only shared memories from `.smart-memory/team.json`.
 *
 * This file is committed to the repo by any team member. All developers on the
 * team get the same project context automatically. The extension reads it as
 * read-only, high-priority memories that are injected alongside personal memories.
 *
 * Schema of team.json:
 * {
 *   "version": 1,
 *   "team": "My Project Team",
 *   "memories": [
 *     { "content": "...", "tags": ["#api"], "priority": 8 },
 *     ...
 *   ]
 * }
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Memory } from './types';

const TEAM_DIR = '.smart-memory';
const TEAM_FILE = 'team.json';

export interface TeamMemoryEntry {
  content: string;
  tags?: string[];
  priority?: number; // 1-10, default 7
}

export interface TeamMemoryFile {
  version: number;
  team?: string;
  memories: TeamMemoryEntry[];
}

/**
 * Load team memories from `.smart-memory/team.json` in each workspace folder.
 * Returns them as virtual Memory objects (negative IDs to distinguish from personal).
 */
export function loadTeamMemories(): Memory[] {
  const wsFolders = vscode.workspace.workspaceFolders;
  if (!wsFolders || wsFolders.length === 0) return [];

  const result: Memory[] = [];
  let virtualId = -1;

  for (const folder of wsFolders) {
    const teamPath = path.join(folder.uri.fsPath, TEAM_DIR, TEAM_FILE);
    if (!fs.existsSync(teamPath)) continue;

    try {
      const raw = fs.readFileSync(teamPath, 'utf-8');
      const data: TeamMemoryFile = JSON.parse(raw);

      if (!data.memories || !Array.isArray(data.memories)) continue;

      for (const entry of data.memories) {
        if (!entry.content) continue;
        result.push({
          id: virtualId--,
          content: entry.content,
          type: 'explicit',
          embedding: [],
          isLatest: true,
          scope: 'global',
          tags: [...(entry.tags ?? []).map(t => t.startsWith('#') ? t : `#${t}`), '#team'],
          recallCount: 0,
          lastRecalledAt: null,
          source: { type: 'team', timestamp: new Date().toISOString() },
          importance: entry.priority ?? 7,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      console.warn(`Smart Memory: Failed to load team memories from ${teamPath}:`, err);
    }
  }

  return result;
}

/**
 * Initialize a `.smart-memory/team.json` scaffold in the workspace.
 */
export async function initTeamMemoryFile(): Promise<string | null> {
  const wsFolders = vscode.workspace.workspaceFolders;
  if (!wsFolders || wsFolders.length === 0) return null;

  const folder = wsFolders[0];
  const dirPath = path.join(folder.uri.fsPath, TEAM_DIR);
  const filePath = path.join(dirPath, TEAM_FILE);

  if (fs.existsSync(filePath)) {
    return filePath;
  }

  const scaffold: TeamMemoryFile = {
    version: 1,
    team: folder.name,
    memories: [
      {
        content: 'Example: Project uses TypeScript strict mode',
        tags: ['#typescript', '#convention'],
        priority: 7,
      },
    ],
  };

  fs.mkdirSync(dirPath, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(scaffold, null, 2), 'utf-8');
  return filePath;
}

/**
 * Watch for changes to team.json and notify the caller.
 */
export function watchTeamMemoryFile(onChange: () => void): vscode.Disposable {
  const pattern = new vscode.RelativePattern(
    vscode.workspace.workspaceFolders?.[0]?.uri ?? '',
    '.smart-memory/team.json'
  );
  const watcher = vscode.workspace.createFileSystemWatcher(pattern);
  watcher.onDidChange(onChange);
  watcher.onDidCreate(onChange);
  watcher.onDidDelete(onChange);
  return watcher;
}
