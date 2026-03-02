import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { MemoryTreeProvider } from './memoryTreeProvider';
import { ActionsTreeProvider } from './actionsTreeProvider';
import { initDb, getMemoryCount, deleteMemory, clearOutdated, getAllMemories, reloadDb, persistStore } from './database';
import { GitHubWatcher } from './githubWatcher';
import { MistakeDetector } from './mistakeDetector';
import { SidebarProvider } from './webview/sidebarProvider';
import { captureAutoContext } from './autoContext';
import { ensureWorkspaceInstructions, refreshCopilotInstructions } from './workspaceInstructions';
import { registerChatParticipant } from './chatParticipant';
import { registerLmTools } from './lmTools';
import { MemoryCodeLensProvider } from './memoryCodeLens';
import { loadTeamMemories, initTeamMemoryFile, watchTeamMemoryFile } from './teamMemory';
import { generateProjectBrief } from './projectBrief';
import { resolveConflictsInteractively } from './conflictResolver';
import { compactInteractively } from './compaction';
import { loadAwsCredentials, promptAndStoreAwsCredentials, hasAwsCredentials } from './awsCredentials';
import { resetBedrockClient } from './bedrockEmbeddings';
import { getEmbedding, getProviderName } from './embeddings';
import type { MemoryStore } from './types';

function registerMcpProvider(
  context: vscode.ExtensionContext,
  serverPath: string
): void {
  try {
    if (!vscode.lm?.registerMcpServerDefinitionProvider) {
      console.warn('Smart Memory: vscode.lm.registerMcpServerDefinitionProvider not available in this VS Code version');
      return;
    }
    const provider = vscode.lm.registerMcpServerDefinitionProvider('smartMemoryProvider', {
      provideMcpServerDefinitions(_token: vscode.CancellationToken) {
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        return [
          new vscode.McpStdioServerDefinition(
            'Smart Memory',
            process.execPath,
            [serverPath],
            {
              SMART_MEMORY_WORKSPACE: wsFolder?.name ?? '',
              SMART_MEMORY_WORKSPACE_URI: wsFolder?.uri.fsPath ?? '',
              SMART_MEMORY_PROVIDER: process.env.SMART_MEMORY_PROVIDER || 'local',
              AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || '',
              AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || '',
              AWS_REGION: process.env.AWS_REGION || 'us-east-1',
            },
            '0.0.3'
          ),
        ];
      },
    });
    context.subscriptions.push(provider);
    console.log('Smart Memory: MCP server provider registered');
  } catch (err) {
    console.error('Smart Memory: Failed to register MCP provider:', err);
  }
}

export async function activate(context: vscode.ExtensionContext) {
  console.log('Smart Memory: activating...');

  // --- 1. Register TreeView ---
  const treeProvider = new MemoryTreeProvider();
  const treeView = vscode.window.createTreeView('smartMemoryView', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(treeView);

  // --- 1a. Register Actions TreeView ---
  const actionsProvider = new ActionsTreeProvider();
  const actionsView = vscode.window.createTreeView('smartMemoryActionsView', {
    treeDataProvider: actionsProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(actionsView);

  // --- 1b. Register Sidebar Webview ---
  const sidebarProvider = new SidebarProvider(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewId, sidebarProvider)
  );

  // --- 2. Status bar ---
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.text = '🧠 Smart Memory';
  statusBar.tooltip = 'Smart Memory';
  statusBar.command = 'smart-memory.searchMemories';
  statusBar.show();
  context.subscriptions.push(statusBar);

  // --- 2a. Load AWS credentials from SecretStorage ---
  await loadAwsCredentials(context);

  // --- 2b. Set embedding provider from settings ---
  const embeddingProvider = vscode.workspace.getConfiguration('smart-memory').get<string>('embeddings.provider', 'local');
  process.env.SMART_MEMORY_PROVIDER = embeddingProvider;
  console.log(`Smart Memory: embeddings provider = ${embeddingProvider}`);

  // --- 3. Init DB in background ---
  let store: MemoryStore | null = null;
  initDb().then((s) => {
    store = s;
    const count = getMemoryCount(store);
    statusBar.text = `🧠 ${count} memories`;
    treeProvider.refresh();
  }).catch(err => {
    console.error('Smart Memory: DB init failed:', err);
    statusBar.text = '🧠 DB Error';
  });

  // --- 4. Register commands ---
  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.refresh', () => {
      treeProvider.refresh();
      sidebarProvider.refresh();
      if (store) {
        statusBar.text = `🧠 ${getMemoryCount(store)} memories`;
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.deleteMemory', async (item?: any) => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      const memoryId = item?.memoryId;
      if (memoryId === undefined) {
        const input = await vscode.window.showInputBox({ prompt: 'Enter memory ID to delete', placeHolder: '1' });
        if (!input) return;
        const id = parseInt(input, 10);
        if (isNaN(id)) { vscode.window.showErrorMessage('Invalid memory ID.'); return; }
        deleteMemory(store, id);
      } else {
        deleteMemory(store, memoryId);
      }
      treeProvider.refresh();
      statusBar.text = `🧠 ${getMemoryCount(store)} memories`;
      vscode.window.showInformationMessage('Memory deleted.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.searchMemories', async () => {
      const query = await vscode.window.showInputBox({ prompt: 'Search memories...', placeHolder: 'e.g., package manager preference' });
      if (!query) return;
      vscode.window.showInformationMessage(`Use Copilot agent mode and ask: "recall memory: ${query}"`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.clearOutdated', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      const confirm = await vscode.window.showWarningMessage('Delete all outdated memories?', { modal: true }, 'Delete');
      if (confirm === 'Delete') {
        const count = clearOutdated(store);
        treeProvider.refresh();
        statusBar.text = `🧠 ${getMemoryCount(store)} memories`;
        vscode.window.showInformationMessage(`Cleared ${count} outdated memories.`);
      }
    })
  );

  // --- 5. Register MCP provider ---
  const serverPath = path.join(context.extensionPath, 'out', 'memoryServer.js');
  registerMcpProvider(context, serverPath);

  // --- 5-aws. AWS Bedrock commands ---
  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.configureAws', async () => {
      const ok = await promptAndStoreAwsCredentials(context);
      if (ok) {
        resetBedrockClient();
        // Re-register MCP provider so child process gets the new env vars
        registerMcpProvider(context, serverPath);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.enableBedrock', async () => {
      // 1. Prompt for Access Key
      const accessKeyId = await vscode.window.showInputBox({
        prompt: 'AWS Access Key ID',
        placeHolder: 'AKIA…',
        ignoreFocusOut: true,
      });
      if (!accessKeyId) return;

      // 2. Prompt for Secret Key
      const secretAccessKey = await vscode.window.showInputBox({
        prompt: 'AWS Secret Access Key',
        placeHolder: 'wJalrXUtn…',
        password: true,
        ignoreFocusOut: true,
      });
      if (!secretAccessKey) return;

      // 3. Store in SecretStorage + process.env
      await context.secrets.store('smart-memory.aws.accessKeyId', accessKeyId);
      await context.secrets.store('smart-memory.aws.secretAccessKey', secretAccessKey);
      process.env.AWS_ACCESS_KEY_ID = accessKeyId;
      process.env.AWS_SECRET_ACCESS_KEY = secretAccessKey;

      // 4. Switch provider setting to bedrock
      const config = vscode.workspace.getConfiguration('smart-memory');
      await config.update('embeddings.provider', 'bedrock', vscode.ConfigurationTarget.Global);
      process.env.SMART_MEMORY_PROVIDER = 'bedrock';

      // 5. Reset client & re-register MCP with new env
      resetBedrockClient();
      registerMcpProvider(context, serverPath);

      vscode.window.showInformationMessage('AWS Bedrock enabled. Provider switched to Bedrock Titan Embed v2.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.reEmbed', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      const provider = getProviderName();
      const confirm = await vscode.window.showWarningMessage(
        `Re-embed all memories using ${provider}? This may take a while.`,
        { modal: true },
        'Re-Embed'
      );
      if (confirm !== 'Re-Embed') return;

      const allMems = getAllMemories(store);
      const latest = allMems.filter(m => m.isLatest);
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Re-embedding memories...', cancellable: true },
        async (progress, token) => {
          let done = 0;
          for (const mem of latest) {
            if (token.isCancellationRequested) break;
            try {
              const newEmb = await getEmbedding(mem.content);
              mem.embedding = newEmb;
            } catch (e) {
              console.error(`Smart Memory: Failed to re-embed memory ${mem.id}:`, e);
            }
            done++;
            progress.report({ increment: (1 / latest.length) * 100, message: `${done}/${latest.length}` });
          }
          persistStore();
          onMemoryChanged();
          vscode.window.showInformationMessage(`Re-embedded ${done} memories using ${provider}.`);
        }
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.showEmbeddingProvider', () => {
      const provider = getProviderName();
      const hasCreds = hasAwsCredentials();
      vscode.window.showInformationMessage(
        `Embedding provider: ${provider}${provider.includes('Bedrock') ? (hasCreds ? ' (credentials configured)' : ' (credentials MISSING)') : ''}`
      );
    })
  );

  // --- 5a. CodeLens provider (declared early so onMemoryChanged can reference it) ---
  const codeLensProvider = new MemoryCodeLensProvider(() => store);
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, codeLensProvider)
  );

  // --- 5b. Register in-process LM tools (no permission dialogs) ---
  const onMemoryChanged = () => {
    treeProvider.refresh();
    sidebarProvider.refresh();
    codeLensProvider.refresh();
    if (store) {
      statusBar.text = `🧠 ${getMemoryCount(store)} memories`;
      // Keep copilot-instructions.md up-to-date with latest memories
      refreshCopilotInstructions(store).catch(() => {});
    }
  };
  registerLmTools(context, () => store, onMemoryChanged);

  // --- 5c. Register @memory chat participant ---
  registerChatParticipant(context, () => store, onMemoryChanged);

  // --- 5b. Export / Import commands ---
  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.exportToFile', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file('smart-memory-export.json'),
        filters: { 'JSON': ['json'] },
      });
      if (!uri) return;
      const latest = getAllMemories(store).filter(m => m.isLatest);
      const exported = latest.map(m => ({
        content: m.content,
        type: m.type,
        scope: m.scope,
        tags: m.tags,
        createdAt: m.createdAt,
      }));
      fs.writeFileSync(uri.fsPath, JSON.stringify(exported, null, 2), 'utf-8');
      vscode.window.showInformationMessage(`Exported ${exported.length} memories to ${uri.fsPath}`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.importFromFile', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'JSON': ['json'] },
      });
      if (!uris || uris.length === 0) return;
      try {
        const raw = fs.readFileSync(uris[0].fsPath, 'utf-8');
        const items: { content: string; type?: string; tags?: string[] }[] = JSON.parse(raw);
        if (!Array.isArray(items)) throw new Error('Expected array');
        let count = 0;
        for (const item of items) {
          if (!item.content) continue;
          const { insertMemory } = await import('./database');
          const tags = Array.isArray(item.tags) ? item.tags : [];
          const type = item.type === 'derived' ? 'derived' : 'explicit';
          insertMemory(store!, item.content, [], type, 'global', tags);
          count++;
        }
        treeProvider.refresh();
        sidebarProvider.refresh();
        statusBar.text = `🧠 ${getMemoryCount(store!)} memories`;
        vscode.window.showInformationMessage(`Imported ${count} memories. Embeddings will be computed by the MCP server.`);
      } catch (e) {
        vscode.window.showErrorMessage(`Import failed: ${(e as Error).message}`);
      }
    })
  );

  // --- 5c. Inject Copilot instructions + Auto-Context Capture (runs once per workspace) ---
  // Inject workspace instructions (pass store when ready so copilot-instructions.md includes memories)
  const injectInstructions = () => {
    ensureWorkspaceInstructions(store).catch(err => console.error('Smart Memory: instructions inject error:', err));
  };
  if (store) injectInstructions();
  else {
    // store loads async — retry once it's ready
    const checkInterval = setInterval(() => {
      if (store) { clearInterval(checkInterval); injectInstructions(); }
    }, 1000);
    setTimeout(() => clearInterval(checkInterval), 30000);
  }
  captureAutoContext().then(() => {
    treeProvider.refresh();
    sidebarProvider.refresh();
    if (store) statusBar.text = `🧠 ${getMemoryCount(store)} memories`;
  }).catch(err => console.error('Smart Memory: auto-context error:', err));

  // --- 5e. Watch team memory file for changes ---
  context.subscriptions.push(watchTeamMemoryFile(() => {
    console.log('Smart Memory: team.json changed, refreshing...');
    codeLensProvider.refresh();
    treeProvider.refresh();
  }));

  // --- 5f. New commands: project brief, resolve conflicts, compact, init team ---
  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.generateBrief', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      const wsName = vscode.workspace.workspaceFolders?.[0]?.name ?? 'Project';
      const brief = generateProjectBrief(store, wsName);
      const doc = await vscode.workspace.openTextDocument({ content: brief, language: 'markdown' });
      await vscode.window.showTextDocument(doc, { preview: true });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.resolveConflicts', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      await resolveConflictsInteractively(store, onMemoryChanged);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.compact', async () => {
      if (!store) { vscode.window.showErrorMessage('Smart Memory: Database not ready yet.'); return; }
      await compactInteractively(store, onMemoryChanged);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('smart-memory.initTeamMemory', async () => {
      const filePath = await initTeamMemoryFile();
      if (filePath) {
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc);
        vscode.window.showInformationMessage('Team memory file created. Edit and commit to share with your team.');
      } else {
        vscode.window.showErrorMessage('No workspace folder open.');
      }
    })
  );

  // --- 6. GitHub Watcher — auto-save failure memories from commits ---
  const githubWatcher = new GitHubWatcher(context, () => {
    treeProvider.refresh();
    if (store) {
      statusBar.text = `\uD83E\uDDE0 ${getMemoryCount(store)} memories`;
    }
  });
  context.subscriptions.push(githubWatcher);

  // --- 7. Mistake Detector — warn when editing near past failures ---
  const mistakeDetector = new MistakeDetector((memoryId) => {
    // When the user clicks "Show Memory", reveal it in the tree view
    vscode.commands.executeCommand('smartMemoryView.focus');
  });
  context.subscriptions.push(mistakeDetector);

  // --- 8. Cleanup old Copilot settings from pre-middleware architecture ---
  cleanupOldCopilotSettings();

  console.log('Smart Memory: activated successfully');
}

/**
 * On activation, clean up any old Copilot codeGeneration.instructions
 * we previously injected (from the pre-middleware architecture).
 */
function cleanupOldCopilotSettings(): void {
  try {
    const config = vscode.workspace.getConfiguration('github.copilot.chat');
    const key = 'codeGeneration.instructions';
    const existing: Array<{ text?: string; file?: string }> = config.get(key, []);
    const cleaned = existing.filter(
      i => !(i.text && i.text.includes('smart-memory-recall'))
    );
    if (cleaned.length !== existing.length) {
      config.update(key, cleaned.length > 0 ? cleaned : undefined, vscode.ConfigurationTarget.Workspace).then(
        () => console.log('Smart Memory: Cleaned up old Copilot codeGeneration instructions'),
        () => { /* ignore */ }
      );
    }
  } catch { /* ignore */ }
}

export function deactivate() {}

