/**
 * Actions Tree Provider — exposes all Smart Memory features in the activity bar.
 *
 * Groups:
 *  🧠 Core Memory    — search, refresh
 *  🔧 Maintenance    — compact, resolve conflicts, clear outdated
 *  📊 Project        — generate brief, auto-context
 *  👥 Team           — init team memory, team file watcher
 *  📦 Import/Export  — export, import
 *  🛡️ Failure Safety — GitHub watcher, mistake detector
 *  🔌 MCP Server     — 11 tools over stdio
 *  💡 Copilot        — @memory chat participant, LM tools, CodeLens
 */

import * as vscode from 'vscode';

type ActionGroup =
  | '🧠 Core Memory'
  | '🔧 Maintenance'
  | '📊 Project'
  | '👥 Team & Collaboration'
  | '📦 Import / Export'
  | '🛡️ Failure Safety'
  | '☁️ AWS Bedrock'
  | '🔌 MCP Server (11 tools)'
  | '💡 Copilot Integration';

interface ActionItem {
  label: string;
  description?: string;
  command?: string;
  icon?: string;
  tooltip?: string;
}

const ACTION_GROUPS: Record<ActionGroup, ActionItem[]> = {
  '🧠 Core Memory': [
    {
      label: 'Search Memories',
      description: 'Semantic search across all memories',
      command: 'smart-memory.searchMemories',
      icon: 'search',
    },
    {
      label: 'Refresh',
      description: 'Reload from disk',
      command: 'smart-memory.refresh',
      icon: 'refresh',
    },
  ],
  '🔧 Maintenance': [
    {
      label: 'Compact Memories (GC)',
      description: 'Merge redundant memories',
      command: 'smart-memory.compact',
      icon: 'fold',
    },
    {
      label: 'Resolve Conflicts',
      description: 'Fix contradictory memories',
      command: 'smart-memory.resolveConflicts',
      icon: 'git-compare',
    },
    {
      label: 'Clear Outdated',
      description: 'Delete superseded memories',
      command: 'smart-memory.clearOutdated',
      icon: 'clear-all',
    },
  ],
  '📊 Project': [
    {
      label: 'Generate Project Brief',
      description: 'Synthesize memories into Markdown',
      command: 'smart-memory.generateBrief',
      icon: 'book',
    },
    {
      label: 'Auto-Context Capture',
      description: 'Runs on activation — captures workspace structure',
      icon: 'eye',
      tooltip: 'Auto-Context runs automatically when the extension activates. It analyzes your workspace and saves structural/project facts.',
    },
  ],
  '👥 Team & Collaboration': [
    {
      label: 'Initialize Team Memory',
      description: 'Create team.json in workspace',
      command: 'smart-memory.initTeamMemory',
      icon: 'organization',
    },
    {
      label: 'Team File Watcher',
      description: 'Active — watches team.json for changes',
      icon: 'eye-watch',
      tooltip: 'Automatically watches .smart-memory/team.json for changes and refreshes the memory store.',
    },
  ],
  '📦 Import / Export': [
    {
      label: 'Export to File',
      description: 'Save memories as JSON',
      command: 'smart-memory.exportToFile',
      icon: 'export',
    },
    {
      label: 'Import from File',
      description: 'Load memories from JSON',
      command: 'smart-memory.importFromFile',
      icon: 'import',
    },
  ],
  '🛡️ Failure Safety': [
    {
      label: 'GitHub Watcher',
      description: 'Auto-saves failure memories from commits',
      icon: 'github',
      tooltip: 'Monitors git commits for reverts, fix commits, and error patterns. Automatically saves failure-context memories.',
    },
    {
      label: 'Mistake Detector',
      description: 'Warns when editing near past failures',
      icon: 'warning',
      tooltip: 'Watches file edits and warns when you are modifying code near lines associated with past production failures.',
    },
    {
      label: 'Check Past Failures',
      description: 'Available via MCP / @memory',
      icon: 'shield',
      tooltip: 'Use the check_past_failures MCP tool or ask @memory to check if a planned change is similar to past failures.',
    },
  ],
  '☁️ AWS Bedrock': [
    {
      label: 'Enable Bedrock',
      description: 'Enter AWS Key & Secret, switch to Bedrock',
      command: 'smart-memory.enableBedrock',
      icon: 'cloud-upload',
    },
    {
      label: 'Configure AWS Credentials',
      description: 'Update Access Key & Secret',
      command: 'smart-memory.configureAws',
      icon: 'key',
    },
    {
      label: 'Show Embedding Provider',
      description: 'Check current provider & status',
      command: 'smart-memory.showEmbeddingProvider',
      icon: 'info',
    },
    {
      label: 'Re-Embed All Memories',
      description: 'Recompute vectors with current provider',
      command: 'smart-memory.reEmbed',
      icon: 'sync',
    },
    {
      label: 'Provider: Local (default)',
      description: 'Xenova/MiniLM-L6-v2, 384-dim, offline',
      icon: 'device-desktop',
      tooltip: 'Set smart-memory.embeddings.provider to "local" in Settings. Works offline, no AWS account needed.',
    },
    {
      label: 'Provider: Bedrock (optional)',
      description: 'Titan Embed v2, 512-dim, Free Tier',
      icon: 'cloud',
      tooltip: 'Set smart-memory.embeddings.provider to "bedrock" in Settings. Requires AWS credentials. 1M free tokens/month.',
    },
  ],
  '🔌 MCP Server (11 tools)': [
    {
      label: 'save_memory',
      description: 'Save preferences with auto-tagging',
      icon: 'save',
    },
    {
      label: 'recall_memory',
      description: 'Semantic search with token budget',
      icon: 'search',
    },
    {
      label: 'list_memories',
      description: 'List all / by type / scope',
      icon: 'list-flat',
    },
    {
      label: 'delete_memory',
      description: 'Delete by ID',
      icon: 'trash',
    },
    {
      label: 'update_memory',
      description: 'Update content in-place',
      icon: 'edit',
    },
    {
      label: 'tag_memory',
      description: 'Add / remove tags',
      icon: 'tag',
    },
    {
      label: 'memory_stats',
      description: 'Store statistics & breakdown',
      icon: 'graph',
    },
    {
      label: 'related_memories',
      description: 'Graph traversal (1-2 hops)',
      icon: 'type-hierarchy',
    },
    {
      label: 'check_past_failures',
      description: 'Risk check before changes',
      icon: 'shield',
    },
    {
      label: 'export_memories',
      description: 'JSON/Markdown export via MCP',
      icon: 'export',
    },
    {
      label: 'import_memories',
      description: 'Bulk import via MCP',
      icon: 'import',
    },
  ],
  '💡 Copilot Integration': [
    {
      label: '@memory Chat Participant',
      description: 'Chat with auto-saving memory',
      icon: 'comment-discussion',
      tooltip: 'Use @memory in Copilot Chat. Preferences are automatically saved during conversation.',
    },
    {
      label: 'LM Tools (in-process)',
      description: 'save_memory & recall_memory — no permission dialogs',
      icon: 'tools',
      tooltip: 'Registered as vscode.lm tools. Copilot discovers and uses these automatically without MCP approval dialogs.',
    },
    {
      label: 'CodeLens Annotations',
      description: 'Inline memory indicators on files',
      icon: 'symbol-misc',
      tooltip: 'Shows CodeLens above code sections that have related memories stored.',
    },
    {
      label: 'Instructions Injection',
      description: 'Auto-updates copilot-instructions.md',
      icon: 'file-text',
      tooltip: 'Writes .github/instructions/smart-memory.instructions.md with remembered context so Copilot always has your preferences.',
    },
  ],
};

/* ---- Tree Items ---- */

export class ActionTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsible: vscode.TreeItemCollapsibleState,
    opts?: {
      command?: string;
      icon?: string;
      description?: string;
      tooltip?: string;
    }
  ) {
    super(label, collapsible);
    if (opts?.description) this.description = opts.description;
    if (opts?.tooltip) this.tooltip = opts.tooltip;
    if (opts?.icon) {
      this.iconPath = new vscode.ThemeIcon(opts.icon);
    }
    if (opts?.command) {
      this.command = {
        command: opts.command,
        title: label,
      };
    }
    // Groups get a different context value
    if (collapsible !== vscode.TreeItemCollapsibleState.None) {
      this.contextValue = 'actionGroup';
    } else {
      this.contextValue = opts?.command ? 'actionCommand' : 'actionInfo';
    }
  }
}

/* ---- Provider ---- */

export class ActionsTreeProvider implements vscode.TreeDataProvider<ActionTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<ActionTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private groupItems: Map<string, ActionTreeItem> = new Map();

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: ActionTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ActionTreeItem): ActionTreeItem[] {
    if (!element) {
      // Root — return groups
      const groups = Object.keys(ACTION_GROUPS) as ActionGroup[];
      return groups.map((g) => {
        const item = new ActionTreeItem(g, vscode.TreeItemCollapsibleState.Collapsed);
        this.groupItems.set(g, item);
        return item;
      });
    }

    // Children of a group
    const groupLabel = element.label as ActionGroup;
    const actions = ACTION_GROUPS[groupLabel];
    if (!actions) return [];

    return actions.map(
      (a) =>
        new ActionTreeItem(a.label, vscode.TreeItemCollapsibleState.None, {
          command: a.command,
          icon: a.icon,
          description: a.description,
          tooltip: a.tooltip ?? a.description,
        })
    );
  }
}
