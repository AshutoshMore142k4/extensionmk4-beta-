import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { Memory, MemoryStore } from './types';

const DB_DIR = path.join(os.homedir(), '.smart-memory');
const DB_PATH = path.join(DB_DIR, 'memories.json');

let _store: MemoryStore | null = null;

function defaultStore(): MemoryStore {
  return {
    version: 3,
    nextId: 1,
    nextEdgeId: 1,
    memories: [],
    edges: [],
  };
}

/** Migrate stores through versions: v1→v2 (scope, tags) then v2→v3 (source, importance) */
function migrateStore(store: MemoryStore): MemoryStore {
  if (store.version < 2) {
    for (const m of store.memories) {
      if ((m as any).scope === undefined) m.scope = 'global';
      if ((m as any).tags === undefined) m.tags = [];
      if ((m as any).recallCount === undefined) m.recallCount = 0;
      if ((m as any).lastRecalledAt === undefined) m.lastRecalledAt = null;
    }
    store.version = 2;
  }
  if (store.version < 3) {
    for (const m of store.memories) {
      if ((m as any).source === undefined) (m as any).source = undefined;
      if ((m as any).importance === undefined) {
        // Auto-compute initial importance from tags
        const hasAntiPattern = m.tags.some(t => t === '#anti-pattern' || t === '#never');
        const hasPref = m.tags.includes('#preference');
        (m as any).importance = hasAntiPattern ? 8 : hasPref ? 6 : 5;
      }
    }
    store.version = 3;
  }
  return store;
}

function saveStore(): void {
  if (!_store) return;
  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(_store), 'utf-8');
  fs.renameSync(tmp, DB_PATH);
}

/** Public save — call after mutating memories in-place (e.g. recallCount updates). */
export function persistStore(): void {
  saveStore();
}

export async function initDb(): Promise<MemoryStore> {
  if (_store) return _store;

  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  if (fs.existsSync(DB_PATH)) {
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf-8');
      _store = migrateStore(JSON.parse(raw) as MemoryStore);
      saveStore();
    } catch {
      _store = defaultStore();
      saveStore();
    }
  } else {
    _store = defaultStore();
    saveStore();
  }

  return _store;
}

export function insertMemory(
  store: MemoryStore,
  content: string,
  embedding: number[],
  type: 'explicit' | 'derived' = 'explicit',
  scope: 'global' | string = 'global',
  tags: string[] = [],
  source?: import('./types').MemorySource,
  importance?: number
): number {
  const id = store.nextId++;
  const now = new Date().toISOString();
  store.memories.push({
    id,
    content,
    type,
    embedding,
    isLatest: true,
    scope,
    tags,
    recallCount: 0,
    lastRecalledAt: null,
    source,
    importance: importance ?? 5,
    createdAt: now,
    updatedAt: now,
  });
  saveStore();
  return id;
}

export function markOutdated(store: MemoryStore, id: number): void {
  const mem = store.memories.find(m => m.id === id);
  if (mem) {
    mem.isLatest = false;
    mem.updatedAt = new Date().toISOString();
    saveStore();
  }
}

export function insertEdge(
  store: MemoryStore,
  fromId: number,
  toId: number,
  relationship: string
): void {
  const id = store.nextEdgeId++;
  store.edges.push({
    id,
    fromId,
    toId,
    relationship,
    createdAt: new Date().toISOString(),
  });
  saveStore();
}

export function getLatestMemories(store: MemoryStore): Memory[] {
  return store.memories
    .filter(m => m.isLatest)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function getAllMemories(store: MemoryStore): Memory[] {
  return [...store.memories]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function deleteMemory(store: MemoryStore, id: number): void {
  store.edges = store.edges.filter(e => e.fromId !== id && e.toId !== id);
  store.memories = store.memories.filter(m => m.id !== id);
  saveStore();
}

export function getMemoryCount(store: MemoryStore): number {
  return store.memories.filter(m => m.isLatest).length;
}

export function clearOutdated(store: MemoryStore): number {
  const count = store.memories.filter(m => !m.isLatest).length;
  store.memories = store.memories.filter(m => m.isLatest);
  saveStore();
  return count;
}

export function reloadDb(): MemoryStore | null {
  if (!fs.existsSync(DB_PATH)) return _store;
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf-8');
    _store = JSON.parse(raw) as MemoryStore;
    return _store;
  } catch {
    return _store;
  }
}

/**
 * Filter latest memories by scope.
 * 'all' returns global + given workspace scope. A specific scope returns that + global.
 */
export function getMemoriesByScope(store: MemoryStore, scope: string): Memory[] {
  if (scope === 'all') return store.memories.filter(m => m.isLatest);
  // Return global memories + memories matching the requested scope
  return store.memories.filter(
    m => m.isLatest && (m.scope === 'global' || m.scope === scope)
  );
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0, magA = 0, magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const magnitude = Math.sqrt(magA) * Math.sqrt(magB);
  return magnitude === 0 ? 0 : dot / magnitude;
}

/** Update the importance score of a memory (0-10). */
export function updateImportance(store: MemoryStore, id: number, importance: number): void {
  const mem = store.memories.find(m => m.id === id);
  if (mem) {
    mem.importance = Math.max(0, Math.min(10, importance));
    mem.updatedAt = new Date().toISOString();
    saveStore();
  }
}

/** Update the source provenance of a memory. */
export function updateSource(store: MemoryStore, id: number, source: import('./types').MemorySource): void {
  const mem = store.memories.find(m => m.id === id);
  if (mem) {
    mem.source = source;
    mem.updatedAt = new Date().toISOString();
    saveStore();
  }
}

/** Find memories whose content includes the given substring (case-insensitive). */
export function findMemoriesByContent(store: MemoryStore, substring: string): import('./types').Memory[] {
  const lower = substring.toLowerCase();
  return store.memories
    .filter(m => m.isLatest && m.content.toLowerCase().includes(lower))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}
