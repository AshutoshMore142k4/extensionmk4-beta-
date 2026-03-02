import * as vscode from 'vscode';
import { initDb, getAllMemories, getLatestMemories, reloadDb } from './database';
import { Memory, MemoryStore } from './types';
import { computeTier, tierIcon } from './tieredMemory';

export class MemoryTreeItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly memoryId?: number
  ) {
    super(label, collapsibleState);
    if (memoryId !== undefined) {
      this.contextValue = 'memory';
    }
  }
}

type GroupLabel = 'Recent' | 'Derived' | 'Outdated' | 'All';

export class MemoryTreeProvider implements vscode.TreeDataProvider<MemoryTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<MemoryTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private store: MemoryStore | null = null;
  private dbReady: Promise<void>;

  constructor() {
    this.dbReady = initDb().then(store => { this.store = store; });
  }

  refresh(): void {
    // Re-read from disk so we pick up writes from the MCP server process
    const reloaded = reloadDb();
    if (reloaded) this.store = reloaded;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: MemoryTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: MemoryTreeItem): Promise<MemoryTreeItem[]> {
    await this.dbReady;
    if (!this.store) return [];

    if (!element) {
      // Root level — return groups
      return [
        new MemoryTreeItem('Recent', vscode.TreeItemCollapsibleState.Expanded),
        new MemoryTreeItem('Derived', vscode.TreeItemCollapsibleState.Collapsed),
        new MemoryTreeItem('Outdated', vscode.TreeItemCollapsibleState.Collapsed),
        new MemoryTreeItem('All', vscode.TreeItemCollapsibleState.Collapsed),
      ];
    }

    const allMemories = getAllMemories(this.store);
    const latestMemories = getLatestMemories(this.store);

    switch (element.label as GroupLabel) {
      case 'Recent': {
        const recent = latestMemories
          .filter((m) => m.type === 'explicit')
          .slice(0, 10);
        return recent.map((m) => this.createMemoryItem(m));
      }
      case 'Derived': {
        const derived = latestMemories.filter((m) => m.type === 'derived');
        return derived.map((m) => this.createMemoryItem(m));
      }
      case 'Outdated': {
        const outdated = allMemories.filter((m) => !m.isLatest);
        return outdated.map((m) => this.createMemoryItem(m, true));
      }
      case 'All': {
        return allMemories.map((m) => this.createMemoryItem(m));
      }
      default:
        return [];
    }
  }

  private createMemoryItem(memory: Memory, outdated = false): MemoryTreeItem {
    const truncated =
      memory.content.length > 60
        ? memory.content.substring(0, 57) + '...'
        : memory.content;

    const tier = computeTier(memory);
    const prefix = outdated ? '⊘ ' : `${tierIcon(tier)} `;
    const timeAgo = getRelativeTime(memory.createdAt);

    const item = new MemoryTreeItem(
      `${prefix}${truncated}`,
      vscode.TreeItemCollapsibleState.None,
      memory.id
    );

    const tagStr = memory.tags?.length ? `\nTags: ${memory.tags.join(', ')}` : '';
    const scopeStr = memory.scope && memory.scope !== 'global' ? `\nScope: workspace` : '\nScope: global';
    const recallStr = memory.recallCount ? `\nRecalled: ${memory.recallCount} time(s)` : '';
    const tierStr = `\nTier: ${tier}`;

    item.tooltip = `${memory.content}\n\nType: ${memory.type}\nCreated: ${memory.createdAt}${scopeStr}${tagStr}${recallStr}${tierStr}\n${timeAgo}`;
    item.description = timeAgo;
    return item;
  }
}

function getRelativeTime(timestamp: string): string {
  const now = Date.now();
  const then = new Date(timestamp + 'Z').getTime();
  const diffMs = now - then;
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMs / 3600000);
  const diffDay = Math.floor(diffMs / 86400000);

  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${diffDay}d ago`;
}
