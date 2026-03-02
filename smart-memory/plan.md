# Smart Memory — Implementation Plan

> This document is the **single source of truth** for building the Smart Memory VS Code extension.
> Copilot agents must read this before implementing any feature.

---

## Current State (v0.0.2 — Week 1 Complete)

### Architecture

```
Extension Host Process              MCP Server Child Process (stdio)
┌─────────────────────┐             ┌───────────────────────────┐
│ extension.ts        │  spawns →   │ memoryServer.ts           │
│ memoryTreeProvider  │             │ 4 MCP tools               │
│ UI, commands        │             │ database.ts (JSON store)  │
└─────────┬───────────┘             │ embeddings.ts (local ONNX)│
          │ reads                   └───────────┬───────────────┘
          ▼                                     │ reads/writes
     ~/.smart-memory/memories.json  ◄───────────┘
```

### Files

| File | Purpose |
|---|---|
| `src/types.ts` | `Memory`, `Edge`, `MemoryStore` interfaces |
| `src/database.ts` | Flat JSON store at `~/.smart-memory/memories.json`, atomic writes |
| `src/embeddings.ts` | Local embeddings via `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`, q8, 384-dim) |
| `src/memoryServer.ts` | MCP server with 4 tools: `save_memory`, `recall_memory`, `list_memories`, `delete_memory` |
| `src/extension.ts` | VS Code extension entry — tree view, status bar, commands, MCP provider registration |
| `src/memoryTreeProvider.ts` | TreeDataProvider grouping memories into Recent/Derived/Outdated/All |
| `src/keyManager.ts` | **DEPRECATED** — stub file, no longer used |
| `esbuild.js` | Build script producing `out/extension.js` + `out/memoryServer.js` |
| `package.json` | Extension manifest, v0.0.2 |

### Current `Memory` Type

```ts
interface Memory {
  id: number;
  content: string;
  type: 'explicit' | 'derived';
  embedding: number[];       // 384-dim float array
  isLatest: boolean;
  createdAt: string;         // ISO 8601
  updatedAt: string;
}
```

### Constants

| Constant | Value | Location |
|---|---|---|
| `CONTRADICTION_THRESHOLD` | 0.85 | `memoryServer.ts` |
| `RELEVANCE_THRESHOLD` | 0.3 | `memoryServer.ts` |
| Model | `Xenova/all-MiniLM-L6-v2` (q8) | `embeddings.ts` |
| Store path | `~/.smart-memory/memories.json` | `database.ts` |
| Model cache | `~/.smart-memory/models/` | `embeddings.ts` |

### Dependencies

```json
{
  "@huggingface/transformers": "^3.0.0",
  "@modelcontextprotocol/sdk": "^1.5.0",
  "onnxruntime-node": "^1.20.0",
  "zod": "^3.25.0"
}
```

---

## Conventions & Rules

1. **No cloud API calls** — all computation (embeddings, similarity, contradiction) runs locally. Never add OpenAI/Anthropic/Google API calls.
2. **Flat JSON store** — no SQLite, no WASM. Atomic writes via `tmp` + `rename`.
3. **MemoryStore version field** — bump `version` in `defaultStore()` when schema changes. Add migration logic in `initDb()` for old stores.
4. **MCP tools** — register via `server.registerTool()`. Each tool returns `{ content: [{ type: 'text', text: string }] }`.
5. **Embeddings are lazy** — `initEmbeddings()` is called on first `getEmbedding()` call, not at server startup. This keeps MCP handshake instant.
6. **Two-process model** — extension host reads the JSON store (for tree view). MCP server process reads/writes. Both share `~/.smart-memory/memories.json`.
7. **esbuild externals** — `vscode`, `onnxruntime-node`, `sharp` are external. Never bundle them.
8. **Test after each task** — build with `npm run build`, then pipe JSON-RPC to `node out/memoryServer.js` to verify tools work.
9. **No breaking changes to existing tools** — new params must be `optional()` with `.default()`.

---

## Week 2 — Core Features

> Goal: Cross-workspace memory, smarter recall, richer Memory type.

### 2.1 Update `Memory` Type

**File:** `src/types.ts`

Add these fields to the `Memory` interface:

```ts
interface Memory {
  // existing fields...
  scope: 'global' | string;     // 'global' or workspace folder name hash
  tags: string[];                // user or auto-assigned tags, e.g. ['#typescript', '#preference']
  recallCount: number;           // incremented each time this memory is returned by recall_memory
  lastRecalledAt: string | null; // ISO 8601 timestamp of last recall, null if never recalled
}
```

Add to `MemoryStore`:

```ts
interface MemoryStore {
  version: 2;                    // bump from 1
  // ...existing fields
}
```

**Migration logic** in `database.ts` `initDb()`:
- If loaded store has `version === 1`, iterate all memories and set:
  - `scope = 'global'`
  - `tags = []`
  - `recallCount = 0`
  - `lastRecalledAt = null`
- Then set `store.version = 2` and save.

**Default values** in `insertMemory()`:
- `scope`: accept as parameter with default `'global'`
- `tags`: accept as parameter with default `[]`
- `recallCount`: always `0`
- `lastRecalledAt`: always `null`

### 2.2 Workspace Scoping

**Concept:** Memories can be global (apply everywhere) or workspace-scoped (relevant to a specific project). On recall, both global and current-workspace memories are searched and merged.

**Implementation:**

1. **Pass workspace info via env var** — In `extension.ts` `registerMcpProvider()`, pass the current workspace folder name in the MCP server env:
   ```ts
   new vscode.McpStdioServerDefinition(
     'Smart Memory',
     process.execPath,
     [serverPath],
     {
       SMART_MEMORY_WORKSPACE: vscode.workspace.workspaceFolders?.[0]?.name ?? '',
       SMART_MEMORY_WORKSPACE_URI: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '',
     },
     '0.0.2'
   )
   ```

2. **Read in memoryServer.ts** — At startup, read `process.env.SMART_MEMORY_WORKSPACE` and compute a short hash (first 8 chars of SHA-256 hex). Store as `currentWorkspaceScope`.

3. **Modify `save_memory` tool** — Add optional `scope` param:
   ```ts
   scope: z.enum(['global', 'workspace']).optional().default('global')
     .describe('Whether this memory applies globally or only to the current workspace')
   ```
   When `scope === 'workspace'`, set `memory.scope = currentWorkspaceScope`. When `'global'`, set `memory.scope = 'global'`.

4. **Modify `recall_memory` tool** — Add optional `scope` param:
   ```ts
   scope: z.enum(['global', 'workspace', 'all']).optional().default('all')
     .describe('Search scope: global only, current workspace only, or all (default)')
   ```
   - `'all'` (default) — search both global + current workspace memories
   - `'global'` — search only `scope === 'global'`
   - `'workspace'` — search only `scope === currentWorkspaceScope`

5. **Modify `list_memories` tool** — Add same `scope` filter param.

6. **Helper in `database.ts`**:
   ```ts
   export function getMemoriesByScope(store: MemoryStore, scope: string | 'global' | 'all'): Memory[] {
     if (scope === 'all') return store.memories.filter(m => m.isLatest);
     return store.memories.filter(m => m.isLatest && (m.scope === scope || m.scope === 'global'));
   }
   ```

> **Important:** All memories stay in one JSON file. Scoping is a filter, not separate files. This keeps cross-scope recall simple.

### 2.3 Token-Budgeted Recall

**File:** Create `src/tokenBudget.ts`

**Concept:** LLM context windows are expensive. `recall_memory` should return the most relevant memories that fit within a token budget, not just top-N.

**Implementation:**

1. **Simple token estimator** — No need for a tokenizer library. Use the heuristic: `tokens ≈ ceil(text.length / 4)`. This is close enough for English text.

   ```ts
   export function estimateTokens(text: string): number {
     return Math.ceil(text.length / 4);
   }
   ```

2. **Budget-aware selection** — Given scored memories, greedily pick from highest score until budget is exhausted:

   ```ts
   export function selectWithinBudget(
     scored: { memory: Memory; score: number }[],
     budget: number  // max tokens
   ): { memory: Memory; score: number }[] {
     const selected: { memory: Memory; score: number }[] = [];
     let used = 0;
     for (const item of scored) {
       const cost = estimateTokens(item.memory.content);
       if (used + cost > budget) continue; // skip if over budget, try next (smaller) one
       selected.push(item);
       used += cost;
     }
     return selected;
   }
   ```

3. **Deduplication** — Before budget selection, deduplicate memories with cosine similarity > 0.92 (keep the one with higher recall count or more recent):

   ```ts
   export function deduplicateMemories(
     scored: { memory: Memory; score: number }[],
     threshold: number = 0.92
   ): { memory: Memory; score: number }[] {
     const kept: { memory: Memory; score: number }[] = [];
     for (const item of scored) {
       const isDup = kept.some(k =>
         cosineSimilarity(k.memory.embedding, item.memory.embedding) > threshold
       );
       if (!isDup) kept.push(item);
     }
     return kept;
   }
   ```

4. **Update `recall_memory` tool** — Add params:
   ```ts
   tokenBudget: z.number().optional().default(300)
     .describe('Maximum estimated tokens for returned memories (default: 300)'),
   format: z.enum(['full', 'compact']).optional().default('full')
     .describe('Output format: full (with metadata) or compact (content only)')
   ```

   Pipeline: `filter by scope` → `score` → `filter > RELEVANCE_THRESHOLD` → `sort desc` → `deduplicate` → `selectWithinBudget` → `increment recallCount` → `format output`

5. **Increment `recallCount`** — After selecting memories for recall, update each:
   ```ts
   memory.recallCount++;
   memory.lastRecalledAt = new Date().toISOString();
   ```
   Then `saveStore()` once.

6. **Compact format** — When `format === 'compact'`, return just the content lines without scores/types:
   ```
   - Prefers pnpm over npm
   - Uses TypeScript for all projects
   - Chose Zustand for state management
   ```

### 2.4 Auto-Tagging (Improvement)

**File:** Create `src/autoTag.ts`

**Concept:** When saving a memory, auto-detect relevant tags from the content using keyword matching. No LLM needed.

```ts
const TAG_RULES: { pattern: RegExp; tag: string }[] = [
  { pattern: /\b(prefer|prefers|preference|always use|never use|instead of)\b/i, tag: '#preference' },
  { pattern: /\b(typescript|ts|\.tsx?)\b/i, tag: '#typescript' },
  { pattern: /\b(javascript|js|\.jsx?)\b/i, tag: '#javascript' },
  { pattern: /\b(python|\.py)\b/i, tag: '#python' },
  { pattern: /\b(react|next\.?js|remix)\b/i, tag: '#react' },
  { pattern: /\b(vue|nuxt)\b/i, tag: '#vue' },
  { pattern: /\b(node\.?js|express|fastify|hono)\b/i, tag: '#node' },
  { pattern: /\b(docker|container|k8s|kubernetes)\b/i, tag: '#devops' },
  { pattern: /\b(bug|fix|error|crash|issue|broke)\b/i, tag: '#bugfix' },
  { pattern: /\b(deploy|ci\/cd|pipeline|github ?actions?|vercel|netlify)\b/i, tag: '#deployment' },
  { pattern: /\b(test|jest|vitest|playwright|cypress)\b/i, tag: '#testing' },
  { pattern: /\b(db|database|postgres|mysql|mongo|sqlite|prisma|drizzle)\b/i, tag: '#database' },
  { pattern: /\b(api|rest|graphql|grpc|endpoint)\b/i, tag: '#api' },
  { pattern: /\b(auth|jwt|oauth|session|login)\b/i, tag: '#auth' },
  { pattern: /\b(style|css|tailwind|scss|styled)\b/i, tag: '#styling' },
  { pattern: /\b(git|branch|merge|rebase|commit)\b/i, tag: '#git' },
  { pattern: /\b(perf|performance|optimize|latency|memory leak)\b/i, tag: '#performance' },
  { pattern: /\b(security|vulnerability|cve|xss|sql injection)\b/i, tag: '#security' },
];

export function autoTag(content: string): string[] {
  const tags = new Set<string>();
  for (const rule of TAG_RULES) {
    if (rule.pattern.test(content)) tags.add(rule.tag);
  }
  return [...tags];
}
```

Integrate in `save_memory`: `const tags = [...userTags, ...autoTag(content)]` (deduplicated).

### Week 2 Checklist

- [ ] Update `Memory` interface in `types.ts` (add `scope`, `tags`, `recallCount`, `lastRecalledAt`)
- [ ] Bump `MemoryStore.version` to 2, add migration in `initDb()`
- [ ] Update `insertMemory()` to accept `scope` and `tags` params
- [ ] Pass workspace env vars in `extension.ts` MCP definition
- [ ] Read workspace env in `memoryServer.ts`, compute scope hash
- [ ] Add `scope` param to `save_memory`, `recall_memory`, `list_memories` tools
- [ ] Add `getMemoriesByScope()` helper in `database.ts`
- [ ] Create `src/tokenBudget.ts` with `estimateTokens`, `selectWithinBudget`, `deduplicateMemories`
- [ ] Add `tokenBudget` and `format` params to `recall_memory`
- [ ] Implement recall count tracking in `recall_memory`
- [ ] Create `src/autoTag.ts` with `autoTag()` function
- [ ] Integrate auto-tagging in `save_memory`
- [ ] Add optional `tags` param to `save_memory` tool
- [ ] Build and test all tools via JSON-RPC pipe

---

## Week 3 — Intelligence Layer

> Goal: Tiered memory, richer tools, graph traversal.

### 3.1 Tiered Memory

**File:** Create `src/tieredMemory.ts`

**Concept:** Memories are classified as hot, warm, or cold based on recency and recall frequency. Hot memories are prioritized in recall; cold memories can be archived.

**Tier rules:**

| Tier | Criteria | Recall priority |
|---|---|---|
| `hot` | recallCount ≥ 3 OR created within last 7 days | 1.0x score multiplier |
| `warm` | recallCount ≥ 1 OR created within last 30 days | 0.9x score multiplier |
| `cold` | recallCount === 0 AND created > 30 days ago | 0.7x score multiplier |

```ts
export type MemoryTier = 'hot' | 'warm' | 'cold';

export function computeTier(memory: Memory): MemoryTier {
  const ageMs = Date.now() - new Date(memory.createdAt).getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);

  if (memory.recallCount >= 3 || ageDays <= 7) return 'hot';
  if (memory.recallCount >= 1 || ageDays <= 30) return 'warm';
  return 'cold';
}

export function tierMultiplier(tier: MemoryTier): number {
  switch (tier) {
    case 'hot': return 1.0;
    case 'warm': return 0.9;
    case 'cold': return 0.7;
  }
}
```

**Integration in `recall_memory`:** After computing cosine similarity, multiply by `tierMultiplier(computeTier(memory))` before sorting.

**Add `tier` param to `recall_memory`:**
```ts
tier: z.enum(['all', 'hot', 'warm', 'cold']).optional().default('all')
  .describe('Filter by memory tier: hot (frequently used), warm, cold, or all')
```

### 3.2 New Tools: `update_memory`, `tag_memory`, `memory_stats`

#### `update_memory`

Update a memory's content in-place, re-compute embedding:

```ts
inputSchema: {
  id: z.number().describe('Memory ID to update'),
  content: z.string().describe('New content for the memory'),
}
```

Implementation:
- Find memory by id
- Compute new embedding
- Update `content`, `embedding`, `updatedAt`
- Run contradiction check against other memories (same as save)
- Save store

#### `tag_memory`

Add or remove tags from a memory:

```ts
inputSchema: {
  id: z.number().describe('Memory ID'),
  add: z.array(z.string()).optional().default([]).describe('Tags to add'),
  remove: z.array(z.string()).optional().default([]).describe('Tags to remove'),
}
```

Implementation:
- Find memory by id
- Add tags from `add` (prefix with `#` if missing, deduplicate)
- Remove tags in `remove`
- Save store

#### `memory_stats`

Return statistics about the memory store:

```ts
inputSchema: {} // no params
```

Returns:
```
Total: 42 memories (38 latest, 4 outdated)
Scope: 30 global, 12 workspace
Tier: 15 hot, 18 warm, 9 cold
Top tags: #preference (12), #typescript (8), #bugfix (5)
```

### 3.3 `related_memories` Tool

Expose the edges table for graph traversal:

```ts
inputSchema: {
  id: z.number().describe('Starting memory ID'),
  depth: z.number().optional().default(1).describe('Traversal depth (1 or 2 hops)'),
}
```

Implementation:
- BFS from the given memory ID through edges table
- Up to `depth` hops (max 2 to avoid explosion)
- Return chain: `Memory A --[contradicts]--> Memory B --[derived_from]--> Memory C`
- Include content snippets (first 80 chars)

**New edge relationships** to generate automatically:
- `contradicts` — when save_memory marks an old memory as outdated, create an edge
- `updates` — when update_memory modifies a memory, link old→new
- `related` — when two memories score > 0.7 similarity, auto-link on save

### Week 3 Checklist

- [ ] Create `src/tieredMemory.ts` with `computeTier()`, `tierMultiplier()`
- [ ] Integrate tier scoring in `recall_memory` pipeline
- [ ] Add `tier` filter param to `recall_memory`
- [ ] Register `update_memory` tool in `memoryServer.ts`
- [ ] Register `tag_memory` tool in `memoryServer.ts`
- [ ] Register `memory_stats` tool in `memoryServer.ts`
- [ ] Register `related_memories` tool in `memoryServer.ts`
- [ ] Auto-create `contradicts` edges in `save_memory` when marking outdated
- [ ] Auto-create `related` edges for high-similarity pairs on save
- [ ] Update tree view to show tier indicators (🔥 hot, 🔶 warm, ❄️ cold)
- [ ] Build and test all tools

---

## Week 4 — GitHub Integration

> Goal: Learn from production failures, alert on repeated mistakes.

### 4.1 GitHub Issue/PR Failure Capture

**File:** Create `src/githubWatcher.ts` (runs in extension host, not MCP server)

**Concept:** Listen for GitHub-related events and auto-save production failure memories.

**Approach — File Watcher + Git Hook:**

1. **Watch `.git/COMMIT_EDITMSG`** — After each commit, read the message. If it contains keywords (`fix`, `hotfix`, `revert`, `bug`, `broke`, `regression`, `rollback`), auto-save a memory:
   ```
   [commit fix] Fixed: <commit message> (workspace: <name>, branch: <branch>)
   ```
   Tags: `#production-failure`, `#git`, auto-detected tags from content.

2. **Watch `.git/MERGE_MSG`** — Capture merge commit messages for PRs.

3. **Watch for GitHub CLI output** (optional, best-effort) — If `gh` CLI is available, periodically (every 5 min) check:
   ```sh
   gh issue list --label bug --state open --limit 5 --json title,body,url
   gh pr list --label hotfix --state merged --limit 5 --json title,body,url
   ```
   Save new issues/PRs as memories with `#production-failure` tag.

**Implementation in `extension.ts`:**
```ts
import { GitHubWatcher } from './githubWatcher';

// In activate():
const githubWatcher = new GitHubWatcher(context);
context.subscriptions.push(githubWatcher);
```

The watcher saves memories by **writing directly to the JSON store** (same file the MCP server uses). After writing, it can notify the tree view to refresh.

### 4.2 Mistake Pattern Alerting

**File:** Create `src/mistakeDetector.ts` (runs in extension host)

**Concept:** When a developer saves a file, embed a summary of what they're working on and search for matching `#production-failure` memories. If a match is found, show a VS Code warning.

**Implementation:**

1. **Listen to `vscode.workspace.onDidSaveTextDocument`**.
2. **Debounce** — Max once per file per 60 seconds.
3. **Extract context** — Read the file's first 500 chars + the file name + any git diff (if available).
4. **Embed and search** — Call `getEmbedding()` on the context string, search against memories tagged `#production-failure` with similarity > 0.6.
5. **Show warning** — If match found:
   ```
   ⚠️ Smart Memory: This looks similar to a past issue — "Fixed: CORS headers missing on /api/auth endpoint"
   [Dismiss] [Show Memory]
   ```

**Important caveats:**
- The embedding model runs in the MCP server process. The extension host **cannot** call it directly (it doesn't bundle `@huggingface/transformers`).
- **Solution A (recommended):** Add a `check_similarity` internal function in `database.ts` that the extension host can use (cosine only, no embedding). The extension host reads saved embeddings and compares against the file's embedding.
- **Solution B:** Create a shared embeddings module that both processes can use. This means the extension bundle also needs `@huggingface/transformers` as non-external. **Heavy — avoid if possible.**
- **Solution C (simplest):** The extension host invokes the MCP `recall_memory` tool programmatically via a child process call. Slow but works without architecture changes.

> **Decision needed at implementation time.** Start with Solution C (simplest), optimize later if latency is a problem.

### 4.3 Commit Message Scanner

**File:** Part of `src/githubWatcher.ts`

Auto-save memories from commit messages that indicate fixes:

```ts
const FAILURE_KEYWORDS = /\b(fix|fixed|fixes|hotfix|revert|reverted|bug|broke|broken|regression|rollback)\b/i;

function onCommit(message: string, branch: string, workspace: string): Memory | null {
  if (!FAILURE_KEYWORDS.test(message)) return null;
  return {
    content: `[commit fix] ${message.trim()} (branch: ${branch}, workspace: ${workspace})`,
    scope: computeWorkspaceScope(workspace),
    tags: ['#production-failure', '#git', ...autoTag(message)],
    // ... other fields
  };
}
```

### 4.4 `check_past_failures` Tool

New MCP tool for the agent to proactively check before risky operations:

```ts
inputSchema: {
  description: z.string().describe('What you are about to do or change'),
  file: z.string().optional().describe('File path being modified, if applicable'),
}
```

Implementation:
- Embed the description
- Search only memories tagged `#production-failure`
- Return matches with full context
- If no matches: `"No matching past failures found. Proceed with caution."`
- If matches: `"⚠️ Found N similar past issues:\n- [commit fix] Fixed CORS..."`

### Week 4 Checklist

- [ ] Create `src/githubWatcher.ts` with commit message file watcher
- [ ] Implement `FAILURE_KEYWORDS` regex matching
- [ ] Auto-save failure memories with `#production-failure` tag
- [ ] Create `src/mistakeDetector.ts` with debounced file save listener
- [ ] Implement similarity check against `#production-failure` memories
- [ ] Show VS Code warning notification on match
- [ ] Register `check_past_failures` tool in `memoryServer.ts`
- [ ] Add `githubWatcher` and `mistakeDetector` to extension activation
- [ ] Test end-to-end: commit a "fix" message → memory saved → edit similar file → warning shown
- [ ] Add settings for enable/disable GitHub features (`smart-memory.github.enabled`)

---

## Week 5 — Polish & Distribution

> Goal: Better UI, auto-context, export/import, publish-ready.

### 5.1 Sidebar Webview

**File:** Create `src/webview/sidebarProvider.ts` + `media/sidebar.html`

Replace the basic TreeDataProvider with a richer webview:

- **Search bar** at the top — type to filter memories in real-time
- **Grouping** — by scope (Global / Workspace) → tier (🔥/🔶/❄️) → tags
- **Stats panel** — total memories, top tags, storage size
- **Actions** — edit content, retag, delete, copy to clipboard
- **Memory detail** — click to expand, show full content, related memories, recall history

**Implementation:** Use VS Code Webview API. Keep it simple HTML+CSS+JS (no React/framework). Communicate with extension host via `postMessage`.

### 5.2 Auto-Context Capture

**File:** Create `src/autoContext.ts`

On workspace open (activation), scan key project files and auto-save **workspace-scoped** memories:

| File | What to extract |
|---|---|
| `package.json` | `name`, `dependencies` (frameworks), `scripts` |
| `tsconfig.json` | `target`, `module`, strict mode |
| `.env.example` | Environment variable names (not values!) |
| `Dockerfile` | Base image, exposed ports |
| `.github/workflows/*.yml` | CI platform, trigger events |
| `README.md` | First 3 lines (project description) |

**Rules:**
- Only run once per workspace (track in store: `capturedWorkspaces: string[]`)
- Save as `derived` type with `#auto-context` tag
- Content format: `"Project uses Next.js 14 with TypeScript strict mode"`
- Do NOT save: secrets, API keys, file contents, anything from `.env`

### 5.3 Export / Import

**New MCP tools:**

#### `export_memories`

```ts
inputSchema: {
  scope: z.enum(['all', 'global', 'workspace']).optional().default('all'),
  format: z.enum(['json', 'markdown']).optional().default('json'),
}
```

Returns the memories as a JSON string or markdown list. Strips embeddings from export (they can be recomputed on import).

#### `import_memories`

```ts
inputSchema: {
  data: z.string().describe('JSON string of memories to import'),
  scope: z.enum(['global', 'workspace']).optional().default('global'),
}
```

Accepts an array of `{ content, type, tags }` objects. Computes embeddings and inserts each. Skips near-duplicates (cosine > 0.95 with existing).

**VS Code commands** (in extension.ts):
- `smart-memory.exportToFile` — Saves JSON to a file picker location
- `smart-memory.importFromFile` — Reads JSON from a file picker, writes to store

### 5.4 Additional Improvements

#### Delete `keyManager.ts`
Remove the deprecated stub file entirely. Remove the `smart-memory.setApiKey` command from `package.json` since there's no API key needed.

#### `.vscodeignore` update
Ensure these are excluded from the published VSIX:
```
src/**
node_modules/**
*.ts
tsconfig.json
esbuild.js
.github/**
plan.md
```

#### Add `.gitignore`
```
node_modules/
out/
*.vsix
.smart-memory/
```

#### Extension icon
Replace `media/brain.svg` with a proper 128x128 PNG icon for marketplace listing.

#### README.md
Write a marketplace-ready README with:
- What it does (1 paragraph)
- Features list with screenshots
- How to use (just install — no API key needed!)
- MCP tools reference table
- Privacy section (all data local, no cloud calls)

### Week 5 Checklist

- [ ] Create `src/webview/sidebarProvider.ts` with webview panel
- [ ] Create `media/sidebar.html` with search, grouping, stats
- [ ] Wire webview ↔ extension host messaging
- [ ] Create `src/autoContext.ts` with project file scanning
- [ ] Track captured workspaces to avoid re-scanning
- [ ] Register `export_memories` tool
- [ ] Register `import_memories` tool
- [ ] Add `smart-memory.exportToFile` and `smart-memory.importFromFile` commands
- [ ] Delete `keyManager.ts`, remove `setApiKey` command
- [ ] Update `.vscodeignore`
- [ ] Add `.gitignore`
- [ ] Create marketplace icon
- [ ] Write README.md
- [ ] Final build + test all tools + package VSIX

---

## File Creation Summary

| Week | New Files |
|---|---|
| 2 | `src/tokenBudget.ts`, `src/autoTag.ts` |
| 3 | `src/tieredMemory.ts` |
| 4 | `src/githubWatcher.ts`, `src/mistakeDetector.ts` |
| 5 | `src/webview/sidebarProvider.ts`, `media/sidebar.html`, `src/autoContext.ts`, `.gitignore`, `README.md` |

## File Modification Summary

| Week | Modified Files |
|---|---|
| 2 | `types.ts`, `database.ts`, `memoryServer.ts`, `extension.ts` |
| 3 | `memoryServer.ts`, `memoryTreeProvider.ts`, `database.ts` |
| 4 | `extension.ts`, `memoryServer.ts`, `package.json` |
| 5 | `extension.ts`, `package.json`, `.vscodeignore`, `esbuild.js` |
