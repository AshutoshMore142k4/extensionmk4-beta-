/**
 * GitHub Watcher — monitors git commit/merge messages for failure keywords
 * and auto-saves production failure memories.
 *
 * Runs in the extension host process. Writes directly to the shared JSON store.
 * Embeddings are left empty (backfilled by MCP server on next startup).
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import * as crypto from 'crypto';
import { initDb, insertMemory, reloadDb } from './database';
import { autoTag } from './autoTag';

const FAILURE_KEYWORDS =
  /\b(fix|fixed|fixes|hotfix|revert|reverted|bug|broke|broken|regression|rollback)\b/i;

export class GitHubWatcher implements vscode.Disposable {
  private watchers: vscode.FileSystemWatcher[] = [];
  private processedMessages = new Set<string>();

  constructor(
    private context: vscode.ExtensionContext,
    private onMemorySaved?: () => void
  ) {
    this.setup();
  }

  /* ------------------------------------------------------------------ */

  private setup(): void {
    const config = vscode.workspace.getConfiguration('smart-memory');
    if (!config.get<boolean>('github.enabled', true)) return;

    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    if (!wsFolder) return;

    const gitDir = path.join(wsFolder.uri.fsPath, '.git');
    if (!fs.existsSync(gitDir)) return;

    // Watch COMMIT_EDITMSG (written after each commit)
    this.watchGitFile(wsFolder, '.git/COMMIT_EDITMSG');
    // Watch MERGE_MSG (written for merge commits / PRs)
    this.watchGitFile(wsFolder, '.git/MERGE_MSG');

    console.log('Smart Memory: GitHubWatcher active');
  }

  private watchGitFile(
    wsFolder: vscode.WorkspaceFolder,
    relPath: string
  ): void {
    const pattern = new vscode.RelativePattern(wsFolder, relPath);
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);

    watcher.onDidChange((uri) => this.onCommitFile(uri, wsFolder));
    watcher.onDidCreate((uri) => this.onCommitFile(uri, wsFolder));

    this.watchers.push(watcher);
  }

  /* ------------------------------------------------------------------ */

  private async onCommitFile(
    uri: vscode.Uri,
    wsFolder: vscode.WorkspaceFolder
  ): Promise<void> {
    try {
      // Let git finish writing
      await new Promise((r) => setTimeout(r, 500));

      const raw = fs.readFileSync(uri.fsPath, 'utf-8').trim();
      if (!raw || !FAILURE_KEYWORDS.test(raw)) return;

      // Deduplicate — avoid saving the same commit twice
      const hash = crypto.createHash('md5').update(raw).digest('hex');
      if (this.processedMessages.has(hash)) return;
      this.processedMessages.add(hash);

      // Keep set from growing unbounded
      if (this.processedMessages.size > 100) {
        const arr = [...this.processedMessages];
        this.processedMessages = new Set(arr.slice(-50));
      }

      // Current branch
      let branch = 'unknown';
      try {
        branch = execSync('git rev-parse --abbrev-ref HEAD', {
          cwd: wsFolder.uri.fsPath,
          encoding: 'utf-8',
          timeout: 5000,
        }).trim();
      } catch {
        /* ignore — branch name is nice-to-have */
      }

      // Workspace scope hash
      const workspaceName = wsFolder.name;
      const workspaceScope = crypto
        .createHash('sha256')
        .update(workspaceName)
        .digest('hex')
        .slice(0, 8);

      // Build memory content
      const memoryContent = `[commit fix] ${raw} (branch: ${branch}, workspace: ${workspaceName})`;

      // Tags: always #production-failure + #git + auto-detected
      const tags = [
        '#production-failure',
        '#git',
        ...autoTag(raw),
      ];
      const uniqueTags = [...new Set(tags)];

      // Reload store (pick up any MCP-side writes), then insert
      const store = reloadDb() || (await initDb());
      // Embedding is empty — MCP server backfills on next startup
      insertMemory(store, memoryContent, [], 'derived', workspaceScope, uniqueTags);

      // Notify extension
      this.onMemorySaved?.();

      vscode.window.showInformationMessage(
        `Smart Memory: Saved commit fix — "${raw.substring(0, 60)}${raw.length > 60 ? '...' : ''}"`
      );
    } catch (e) {
      console.error('Smart Memory: GitHubWatcher error:', e);
    }
  }

  /* ------------------------------------------------------------------ */

  dispose(): void {
    this.watchers.forEach((w) => w.dispose());
  }
}
