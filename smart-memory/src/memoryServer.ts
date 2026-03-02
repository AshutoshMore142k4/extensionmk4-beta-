import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as crypto from 'crypto';
import {
  initDb,
  insertMemory,
  markOutdated,
  insertEdge,
  getLatestMemories,
  getAllMemories,
  getMemoriesByScope,
  deleteMemory,
  cosineSimilarity,
  persistStore,
} from './database';
import { getEmbedding } from './embeddings';
import { deduplicateMemories, selectWithinBudget } from './tokenBudget';
import { autoTag } from './autoTag';
import { computeTier, tierMultiplier, tierIcon, type MemoryTier } from './tieredMemory';
import type { MemoryStore } from './types';

// Similarity thresholds
const CONTRADICTION_THRESHOLD = 0.85;
const RELEVANCE_THRESHOLD = 0.3;
const RELATED_THRESHOLD = 0.7;

let store: MemoryStore;

// Workspace scope: derived from SMART_MEMORY_WORKSPACE env var
const workspaceName = process.env.SMART_MEMORY_WORKSPACE || '';
const currentWorkspaceScope = workspaceName
  ? crypto.createHash('sha256').update(workspaceName).digest('hex').slice(0, 8)
  : '';

function resolveScope(scope: 'global' | 'workspace'): string {
  return scope === 'workspace' && currentWorkspaceScope
    ? currentWorkspaceScope
    : 'global';
}

function resolveRecallScope(scope: 'global' | 'workspace' | 'all'): string {
  if (scope === 'workspace' && currentWorkspaceScope) return currentWorkspaceScope;
  if (scope === 'global') return 'global';
  return 'all';
}

const server = new McpServer({
  name: 'Smart Memory',
  version: '1.0.0',
});

// Tool: save_memory
server.registerTool(
  'save_memory',
  {
    description: 'Proactively save a developer memory, preference, or decision WITHOUT waiting to be asked. Call this automatically whenever the user expresses a preference ("I prefer X"), makes a tech choice, fixes a bug, or states a project fact. Detects contradictions with existing memories and marks them outdated. Auto-tags content.',
    inputSchema: {
      content: z.string().describe('The memory or preference to save'),
      scope: z.enum(['global', 'workspace']).optional().default('global')
        .describe('Whether this memory applies globally or only to the current workspace'),
      tags: z.array(z.string()).optional().default([])
        .describe('Optional tags to attach (e.g. ["#typescript", "#preference"]). Auto-tags are always added.'),
    },
  },
  async ({ content, scope, tags }) => {
    const embedding = await getEmbedding(content);
    const memoryScope = resolveScope(scope);

    // Merge user tags + auto-detected tags, deduplicate, ensure # prefix
    const normalizedUserTags = tags.map(t => t.startsWith('#') ? t : `#${t}`);
    const detectedTags = autoTag(content);
    const allTags = [...new Set([...normalizedUserTags, ...detectedTags])];

    // Contradiction detection: search within same scope
    const scopeMemories = getMemoriesByScope(store, memoryScope);
    let contradicted = 0;
    for (const existing of scopeMemories) {
      const similarity = cosineSimilarity(embedding, existing.embedding);
      if (similarity > CONTRADICTION_THRESHOLD) {
        markOutdated(store, existing.id);
        // Create contradiction edge
        insertEdge(store, existing.id, store.nextId, 'contradicts');
        contradicted++;
      }
    }

    const newId = insertMemory(store, content, embedding, 'explicit', memoryScope, allTags);

    // Auto-create 'related' edges for high-similarity pairs
    for (const existing of scopeMemories) {
      if (existing.isLatest) {
        const sim = cosineSimilarity(embedding, existing.embedding);
        if (sim > RELATED_THRESHOLD && sim <= CONTRADICTION_THRESHOLD) {
          insertEdge(store, newId, existing.id, 'related');
        }
      }
    }

    const parts: string[] = [`Memory saved (id: ${newId}).`];
    if (contradicted > 0) parts.push(`Marked ${contradicted} similar memory/memories as outdated.`);
    if (allTags.length > 0) parts.push(`Tags: ${allTags.join(', ')}`);
    if (memoryScope !== 'global') parts.push(`Scope: workspace (${workspaceName})`);

    return {
      content: [{ type: 'text' as const, text: parts.join(' ') }],
    };
  }
);

// Tool: recall_memory
server.registerTool(
  'recall_memory',
  {
    description: 'Search for relevant memories using semantic similarity. Call this BEFORE answering coding questions to check for relevant user preferences, past decisions, or project context. Returns memories within a token budget, deduplicated.',
    inputSchema: {
      query: z.string().describe('The search query to find relevant memories'),
      limit: z.number().optional().default(10).describe('Maximum number of results to return (default: 10)'),
      scope: z.enum(['global', 'workspace', 'all']).optional().default('all')
        .describe('Search scope: global only, current workspace only, or all (default)'),
      tokenBudget: z.number().optional().default(300)
        .describe('Maximum estimated tokens for returned memories (default: 300)'),
      format: z.enum(['full', 'compact']).optional().default('full')
        .describe('Output format: full (with metadata) or compact (content only)'),
      tier: z.enum(['all', 'hot', 'warm', 'cold']).optional().default('all')
        .describe('Filter by memory tier: hot (frequently used), warm, cold, or all'),
    },
  },
  async ({ query, limit, scope, tokenBudget, format, tier }) => {
    const queryEmbedding = await getEmbedding(query);
    const recallScope = resolveRecallScope(scope);

    // Get memories matching scope
    const memories = recallScope === 'all'
      ? getLatestMemories(store)
      : getMemoriesByScope(store, recallScope);

    // Optionally filter by tier
    const tierFiltered = tier === 'all'
      ? memories
      : memories.filter(m => computeTier(m) === tier);

    // Score (with tier multiplier) → filter → sort → deduplicate → budget-select
    const scored = tierFiltered
      .map((m) => ({
        memory: m,
        score: cosineSimilarity(queryEmbedding, m.embedding) * tierMultiplier(computeTier(m)),
      }))
      .filter((s) => s.score > RELEVANCE_THRESHOLD)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    const deduped = deduplicateMemories(scored);
    const selected = selectWithinBudget(deduped, tokenBudget);

    if (selected.length === 0) {
      return {
        content: [{ type: 'text' as const, text: 'No memories found.' }],
      };
    }

    // Increment recall counts for selected memories
    const now = new Date().toISOString();
    for (const s of selected) {
      s.memory.recallCount++;
      s.memory.lastRecalledAt = now;
    }
    persistStore();

    if (format === 'compact') {
      const lines = selected.map(s => `- ${s.memory.content}`).join('\n');
      return {
        content: [{
          type: 'text' as const,
          text: `Found ${selected.length} relevant memories:\n${lines}`,
        }],
      };
    }

    const results = selected
      .map(
        (s) => {
          const memTier = computeTier(s.memory);
          const tagStr = s.memory.tags.length > 0 ? ` [${s.memory.tags.join(', ')}]` : '';
          const scopeStr = s.memory.scope !== 'global' ? ` (workspace)` : '';
          return `${tierIcon(memTier)} [${s.memory.type}] (score: ${s.score.toFixed(3)})${tagStr}${scopeStr} ${s.memory.content}`;
        }
      )
      .join('\n');

    return {
      content: [
        {
          type: 'text' as const,
          text: `Found ${selected.length} relevant memories:\n${results}`,
        },
      ],
    };
  }
);

// Tool: list_memories
server.registerTool(
  'list_memories',
  {
    description: 'List all stored memories, optionally filtered by type and scope.',
    inputSchema: {
      type: z
        .enum(['all', 'explicit', 'derived', 'outdated'])
        .optional()
        .default('all')
        .describe('Filter by memory type: all, explicit, derived, or outdated'),
      scope: z.enum(['global', 'workspace', 'all']).optional().default('all')
        .describe('Filter by scope: global only, current workspace only, or all (default)'),
    },
  },
  async ({ type, scope }) => {
    const recallScope = resolveRecallScope(scope);

    let memories;
    if (type === 'outdated') {
      memories = getAllMemories(store).filter((m) => !m.isLatest);
    } else if (type === 'all') {
      memories = recallScope === 'all'
        ? getAllMemories(store)
        : getMemoriesByScope(store, recallScope);
    } else {
      const base = recallScope === 'all'
        ? getLatestMemories(store)
        : getMemoriesByScope(store, recallScope);
      memories = base.filter((m) => m.type === type);
    }

    if (memories.length === 0) {
      return {
        content: [
          { type: 'text' as const, text: `No ${type} memories found.` },
        ],
      };
    }

    const list = memories
      .map((m) => {
        const tagStr = m.tags.length > 0 ? ` [${m.tags.join(', ')}]` : '';
        const scopeStr = m.scope !== 'global' ? ` (workspace)` : '';
        return `[id:${m.id}] [${m.type}]${tagStr}${scopeStr} ${!m.isLatest ? '[OUTDATED] ' : ''}${m.content}`;
      })
      .join('\n');

    return {
      content: [
        {
          type: 'text' as const,
          text: `${memories.length} memories:\n${list}`,
        },
      ],
    };
  }
);

// Tool: delete_memory
server.registerTool(
  'delete_memory',
  {
    description: 'Delete a specific memory by its ID.',
    inputSchema: {
      id: z.number().describe('The ID of the memory to delete'),
    },
  },
  async ({ id }) => {
    deleteMemory(store, id);
    return {
      content: [
        {
          type: 'text' as const,
          text: `Memory ${id} deleted successfully.`,
        },
      ],
    };
  }
);

// Tool: update_memory
server.registerTool(
  'update_memory',
  {
    description: 'Update an existing memory\'s content in-place. Re-computes embedding and checks for contradictions.',
    inputSchema: {
      id: z.number().describe('Memory ID to update'),
      content: z.string().describe('New content for the memory'),
    },
  },
  async ({ id, content }) => {
    const mem = store.memories.find(m => m.id === id);
    if (!mem) {
      return { content: [{ type: 'text' as const, text: `Memory ${id} not found.` }] };
    }

    const embedding = await getEmbedding(content);

    // Contradiction check against other latest memories
    const others = getLatestMemories(store).filter(m => m.id !== id);
    let contradicted = 0;
    for (const existing of others) {
      const similarity = cosineSimilarity(embedding, existing.embedding);
      if (similarity > CONTRADICTION_THRESHOLD) {
        markOutdated(store, existing.id);
        insertEdge(store, existing.id, id, 'contradicts');
        contradicted++;
      }
    }

    // Create 'updates' edge from old version to itself (preserves history context)
    insertEdge(store, id, id, 'updates');

    // Update in-place
    mem.content = content;
    mem.embedding = embedding;
    mem.updatedAt = new Date().toISOString();
    // Re-tag
    const detectedTags = autoTag(content);
    mem.tags = [...new Set([...mem.tags.filter(t => !t.startsWith('#') || detectedTags.includes(t) || !autoTag('').length), ...detectedTags])];
    // Simpler: just merge existing manual tags + new auto tags
    mem.tags = [...new Set([...mem.tags, ...detectedTags])];
    persistStore();

    const parts = [`Memory ${id} updated.`];
    if (contradicted > 0) parts.push(`Marked ${contradicted} similar memory/memories as outdated.`);
    return { content: [{ type: 'text' as const, text: parts.join(' ') }] };
  }
);

// Tool: tag_memory
server.registerTool(
  'tag_memory',
  {
    description: 'Add or remove tags from an existing memory.',
    inputSchema: {
      id: z.number().describe('Memory ID'),
      add: z.array(z.string()).optional().default([]).describe('Tags to add (e.g. ["#typescript"])'),
      remove: z.array(z.string()).optional().default([]).describe('Tags to remove'),
    },
  },
  async ({ id, add, remove }) => {
    const mem = store.memories.find(m => m.id === id);
    if (!mem) {
      return { content: [{ type: 'text' as const, text: `Memory ${id} not found.` }] };
    }

    // Normalize and add
    const normalized = add.map(t => t.startsWith('#') ? t : `#${t}`);
    const tagSet = new Set([...mem.tags, ...normalized]);

    // Remove
    for (const r of remove) {
      const norm = r.startsWith('#') ? r : `#${r}`;
      tagSet.delete(norm);
    }

    mem.tags = [...tagSet];
    mem.updatedAt = new Date().toISOString();
    persistStore();

    return {
      content: [{ type: 'text' as const, text: `Memory ${id} tags updated: ${mem.tags.join(', ') || '(none)'}` }],
    };
  }
);

// Tool: memory_stats
server.registerTool(
  'memory_stats',
  {
    description: 'Return statistics about the memory store: totals, scope breakdown, tier distribution, and top tags.',
    inputSchema: {},
  },
  async () => {
    const all = store.memories;
    const latest = all.filter(m => m.isLatest);
    const outdated = all.length - latest.length;

    // Scope breakdown
    const globalCount = latest.filter(m => m.scope === 'global').length;
    const workspaceCount = latest.length - globalCount;

    // Tier breakdown
    const tiers = { hot: 0, warm: 0, cold: 0 };
    for (const m of latest) {
      tiers[computeTier(m)]++;
    }

    // Top tags
    const tagCounts = new Map<string, number>();
    for (const m of latest) {
      for (const t of m.tags) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const topTags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag, count]) => `${tag} (${count})`)
      .join(', ');

    const lines = [
      `Total: ${all.length} memories (${latest.length} latest, ${outdated} outdated)`,
      `Scope: ${globalCount} global, ${workspaceCount} workspace`,
      `Tier: ${tiers.hot} hot 🔥, ${tiers.warm} warm 🔶, ${tiers.cold} cold ❄️`,
      `Top tags: ${topTags || '(none)'}`,
      `Edges: ${store.edges.length}`,
    ];

    return {
      content: [{ type: 'text' as const, text: lines.join('\n') }],
    };
  }
);

// Tool: related_memories
server.registerTool(
  'related_memories',
  {
    description: 'Traverse memory graph edges to find related memories starting from a given memory ID.',
    inputSchema: {
      id: z.number().describe('Starting memory ID'),
      depth: z.number().optional().default(1).describe('Traversal depth: 1 or 2 hops (max 2)'),
    },
  },
  async ({ id, depth }) => {
    const startMem = store.memories.find(m => m.id === id);
    if (!startMem) {
      return { content: [{ type: 'text' as const, text: `Memory ${id} not found.` }] };
    }

    const maxDepth = Math.min(depth, 2);
    const visited = new Set<number>([id]);
    const results: string[] = [];
    let frontier = [id];

    for (let d = 0; d < maxDepth; d++) {
      const nextFrontier: number[] = [];
      for (const nodeId of frontier) {
        // Find all edges involving this node
        const edges = store.edges.filter(e => e.fromId === nodeId || e.toId === nodeId);
        for (const edge of edges) {
          const neighborId = edge.fromId === nodeId ? edge.toId : edge.fromId;
          if (visited.has(neighborId)) continue;
          visited.add(neighborId);
          nextFrontier.push(neighborId);

          const neighbor = store.memories.find(m => m.id === neighborId);
          if (neighbor) {
            const snippet = neighbor.content.length > 80
              ? neighbor.content.substring(0, 77) + '...'
              : neighbor.content;
            const direction = edge.fromId === nodeId
              ? `[id:${nodeId}] --[${edge.relationship}]--> [id:${neighborId}]`
              : `[id:${neighborId}] --[${edge.relationship}]--> [id:${nodeId}]`;
            results.push(`${direction}  "${snippet}"`);
          }
        }
      }
      frontier = nextFrontier;
    }

    if (results.length === 0) {
      return {
        content: [{ type: 'text' as const, text: `No related memories found for memory ${id}.` }],
      };
    }

    const header = `Related memories for [id:${id}] "${startMem.content.substring(0, 60)}...":\n`;
    return {
      content: [{ type: 'text' as const, text: header + results.join('\n') }],
    };
  }
);

// Tool: check_past_failures
server.registerTool(
  'check_past_failures',
  {
    description:
      'Check if a planned change is similar to any past production failures or bug fixes. Use before risky operations.',
    inputSchema: {
      description: z
        .string()
        .describe('What you are about to do or change'),
      file: z
        .string()
        .optional()
        .describe('File path being modified, if applicable'),
    },
  },
  async ({ description, file }) => {
    // Ensure any memories with empty embeddings are backfilled first
    await backfillEmbeddings();

    const context = file ? `${file} ${description}` : description;
    const embedding = await getEmbedding(context);

    const failureMemories = store.memories.filter(
      (m) => m.isLatest && m.tags.includes('#production-failure')
    );

    if (failureMemories.length === 0) {
      return {
        content: [
          {
            type: 'text' as const,
            text: 'No past failure memories found. Proceed with caution.',
          },
        ],
      };
    }

    const matches = failureMemories
      .map((m) => ({
        memory: m,
        score:
          m.embedding.length > 0
            ? cosineSimilarity(embedding, m.embedding)
            : 0,
      }))
      .filter((s) => s.score > 0.6)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    if (matches.length === 0) {
      return {
        content: [
          {
            type: 'text' as const,
            text: 'No matching past failures found. Proceed with caution.',
          },
        ],
      };
    }

    const list = matches
      .map(
        (s) =>
          `- (score: ${s.score.toFixed(3)}) ${s.memory.content}`
      )
      .join('\n');

    return {
      content: [
        {
          type: 'text' as const,
          text: `⚠️ Found ${matches.length} similar past issue(s):\n${list}`,
        },
      ],
    };
  }
);

// ---------------------------------------------------------------------------
// Backfill embeddings for memories saved with empty embedding (e.g. by
// the extension-host GitHubWatcher which doesn't load the model).
// ---------------------------------------------------------------------------
async function backfillEmbeddings(): Promise<void> {
  let dirty = false;
  for (const m of store.memories) {
    if (m.embedding.length === 0) {
      try {
        m.embedding = await getEmbedding(m.content);
        dirty = true;
      } catch (e) {
        console.error(`Smart Memory: Failed to embed memory ${m.id}:`, e);
      }
    }
  }
  if (dirty) persistStore();
}

// Tool: export_memories
server.registerTool(
  'export_memories',
  {
    description:
      'Export memories as JSON or markdown. Embeddings are stripped (recomputed on import).',
    inputSchema: {
      scope: z
        .enum(['all', 'global', 'workspace'])
        .optional()
        .default('all')
        .describe('Which memories to export'),
      format: z
        .enum(['json', 'markdown'])
        .optional()
        .default('json')
        .describe('Output format'),
    },
  },
  async ({ scope, format }) => {
    const recallScope = resolveRecallScope(scope);
    const memories =
      recallScope === 'all'
        ? getLatestMemories(store)
        : getMemoriesByScope(store, recallScope);

    if (memories.length === 0) {
      return {
        content: [{ type: 'text' as const, text: 'No memories to export.' }],
      };
    }

    if (format === 'markdown') {
      const lines = memories.map((m) => {
        const tagStr = m.tags.length > 0 ? ` [${m.tags.join(', ')}]` : '';
        return `- ${m.content}${tagStr}`;
      });
      return {
        content: [
          {
            type: 'text' as const,
            text: `# Smart Memory Export\n\n${lines.join('\n')}`,
          },
        ],
      };
    }

    // JSON — strip embeddings
    const exported = memories.map((m) => ({
      content: m.content,
      type: m.type,
      scope: m.scope,
      tags: m.tags,
      createdAt: m.createdAt,
    }));

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(exported, null, 2),
        },
      ],
    };
  }
);

// Tool: import_memories
server.registerTool(
  'import_memories',
  {
    description:
      'Import memories from a JSON array of {content, type?, tags?} objects. Skips near-duplicates.',
    inputSchema: {
      data: z
        .string()
        .describe(
          'JSON string: array of objects with content (required), type, tags'
        ),
      scope: z
        .enum(['global', 'workspace'])
        .optional()
        .default('global')
        .describe('Scope for imported memories'),
    },
  },
  async ({ data, scope }) => {
    let items: { content: string; type?: string; tags?: string[] }[];
    try {
      items = JSON.parse(data);
      if (!Array.isArray(items)) throw new Error('Expected array');
    } catch (e) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Invalid JSON: ${(e as Error).message}`,
          },
        ],
      };
    }

    const memoryScope = resolveScope(scope);
    const existing = getLatestMemories(store);
    let imported = 0;
    let skipped = 0;

    for (const item of items) {
      if (!item.content || typeof item.content !== 'string') {
        skipped++;
        continue;
      }

      const embedding = await getEmbedding(item.content);

      // Skip near-duplicates
      const isDup = existing.some(
        (e) =>
          e.embedding.length > 0 &&
          cosineSimilarity(embedding, e.embedding) > 0.95
      );
      if (isDup) {
        skipped++;
        continue;
      }

      const memType =
        item.type === 'derived' ? 'derived' : 'explicit';
      const tags = Array.isArray(item.tags)
        ? item.tags.map((t: string) =>
            t.startsWith('#') ? t : `#${t}`
          )
        : [];

      insertMemory(store, item.content, embedding, memType, memoryScope, tags);
      imported++;
    }

    return {
      content: [
        {
          type: 'text' as const,
          text: `Imported ${imported} memories. Skipped ${skipped} (duplicates or invalid).`,
        },
      ],
    };
  }
);

// Start the server
async function main() {
  store = await initDb();
  // Backfill any memories that were saved with empty embeddings
  await backfillEmbeddings();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Smart Memory MCP server running on stdio');
}

main().catch((err) => {
  console.error('Failed to start MCP server:', err);
  process.exit(1);
});
