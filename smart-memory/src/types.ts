export interface MemorySource {
  type: 'chat' | 'file' | 'commit' | 'import' | 'auto' | 'team' | 'manual';
  file?: string;            // relative file path if applicable
  conversation?: string;    // chat session identifier
  commit?: string;          // git commit SHA
  timestamp: string;        // ISO 8601 when the source event occurred
}

export interface Memory {
  id: number;
  content: string;
  type: 'explicit' | 'derived';
  embedding: number[];
  isLatest: boolean;
  scope: 'global' | string;          // 'global' or workspace folder name hash
  tags: string[];                     // user or auto-assigned tags, e.g. ['#typescript', '#preference']
  recallCount: number;                // incremented each time this memory is returned by recall_memory
  lastRecalledAt: string | null;      // ISO 8601 timestamp of last recall, null if never recalled
  source?: MemorySource;              // provenance: where this memory came from
  importance: number;                 // 0-10, higher = more important. Auto-computed or user-set
  createdAt: string;
  updatedAt: string;
}

export interface Edge {
  id: number;
  fromId: number;
  toId: number;
  relationship: string;
  createdAt: string;
}

export interface MemoryStore {
  version: number;
  nextId: number;
  nextEdgeId: number;
  memories: Memory[];
  edges: Edge[];
}
