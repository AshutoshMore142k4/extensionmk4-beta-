/**
 * Sidebar Webview Provider — rich memory browser replacing the basic tree view.
 *
 * Features:
 * - Real-time search / filter
 * - Grouping by scope → tier → tags
 * - Stats panel (totals, top tags, storage size)
 * - Actions: delete, copy to clipboard
 * - Expandable memory detail with full content
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { initDb, reloadDb, deleteMemory, getMemoryCount, getAllMemories } from '../database';
import { computeTier, tierIcon } from '../tieredMemory';
import type { Memory, MemoryStore } from '../types';

export class SidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'smartMemorySidebarView';

  private _view?: vscode.WebviewView;

  constructor(private readonly extensionUri: vscode.Uri) {}

  /* ------------------------------------------------------------------ */

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _ctx: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    // Handle messages from the webview
    webviewView.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.command) {
        case 'ready':
        case 'refresh':
          this.sendMemories();
          break;
        case 'delete': {
          const store = reloadDb() || (await initDb());
          deleteMemory(store, msg.id);
          this.sendMemories();
          vscode.window.showInformationMessage(`Memory ${msg.id} deleted.`);
          break;
        }
        case 'copy':
          await vscode.env.clipboard.writeText(msg.text);
          vscode.window.showInformationMessage('Copied to clipboard.');
          break;
        case 'executeCommand':
          if (msg.cmd) {
            vscode.commands.executeCommand(msg.cmd);
          }
          break;
      }
    });
  }

  /* ------------------------------------------------------------------ */

  /** Refresh webview data from the store. */
  public refresh(): void {
    this.sendMemories();
  }

  private async sendMemories(): Promise<void> {
    if (!this._view) return;

    const store = reloadDb() || (await initDb());
    const all = getAllMemories(store);

    // Compute storage size
    const dbPath = path.join(os.homedir(), '.smart-memory', 'memories.json');
    let storageKb = 0;
    try {
      const stat = fs.statSync(dbPath);
      storageKb = Math.round(stat.size / 1024);
    } catch { /* ignore */ }

    // Enrich memories for the webview
    const enriched = all.map((m) => ({
      id: m.id,
      content: m.content,
      type: m.type,
      isLatest: m.isLatest,
      scope: m.scope,
      tags: m.tags,
      recallCount: m.recallCount,
      lastRecalledAt: m.lastRecalledAt,
      createdAt: m.createdAt,
      tier: computeTier(m),
      tierIcon: tierIcon(computeTier(m)),
    }));

    // Stats
    const latest = all.filter((m) => m.isLatest);
    const tagCounts: Record<string, number> = {};
    for (const m of latest) {
      for (const t of m.tags) tagCounts[t] = (tagCounts[t] || 0) + 1;
    }
    const topTags = Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag, count]) => ({ tag, count }));

    this._view.webview.postMessage({
      command: 'update',
      memories: enriched,
      stats: {
        total: all.length,
        latest: latest.length,
        outdated: all.length - latest.length,
        storageKb,
        topTags,
      },
    });
  }

  /* ------------------------------------------------------------------ */

  private getHtml(webview: vscode.Webview): string {
    const htmlPath = path.join(
      this.extensionUri.fsPath,
      'media',
      'sidebar.html'
    );
    let html = fs.readFileSync(htmlPath, 'utf-8');

    // CSP nonce
    const nonce = getNonce();
    html = html.replace(/{{nonce}}/g, nonce);
    html = html.replace(
      /{{cspSource}}/g,
      webview.cspSource
    );

    return html;
  }
}

function getNonce(): string {
  let text = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}
