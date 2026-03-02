# Smart Memory — Persistent Developer Memory for VS Code

> A VS Code extension that gives GitHub Copilot (and other MCP-compatible agents) a **persistent, searchable memory** across sessions. All data stays local — no cloud, no API keys.

## Features

- **Persistent memories** — Save decisions, preferences, and context that survive between sessions
- **Semantic search** — Find relevant memories using natural language (local embeddings via `all-MiniLM-L6-v2`)
- **Tiered recall** — Hot 🔥 / Warm 🔶 / Cold ❄️ memory tiers based on recency and usage
- **Workspace scoping** — Scope memories to specific projects or keep them global
- **Auto-tagging** — Memories are automatically tagged based on content (21 built-in rules)
- **Token-budgeted recall** — Retrieve only what fits within your context window
- **Related memories** — Automatic linking between semantically related memories
- **Export / Import** — Move memories between machines in JSON or Markdown format
- **GitHub integration** — Automatically captures production failures from commit messages
- **Mistake detection** — Warns when you edit files near past failures
- **Auto-context** — Automatically captures project stack info on first open (package.json, tsconfig, Dockerfile, etc.)
- **Rich sidebar** — Browse, search, group, and manage all memories in a webview panel
- **100% local** — All embeddings computed locally, all data stored in `~/.smart-memory/`

## Getting Started

1. Install the extension
2. That's it — no API key needed!

Memories are automatically available to GitHub Copilot via MCP tools. You can also manage them through the **Smart Memory** sidebar.

## MCP Tools Reference

| Tool | Description |
|---|---|
| `save_memory` | Save a new memory with optional type, scope, and tags |
| `recall_memory` | Semantic search with optional scope, type filter, and token budget |
| `list_memories` | List all active memories, optionally filtered by scope |
| `delete_memory` | Delete a memory by ID |
| `update_memory` | Update content of an existing memory (preserves history) |
| `tag_memory` | Add or remove tags on a memory |
| `memory_stats` | Get statistics: counts by type, tier, scope, and storage size |
| `related_memories` | Find memories semantically related to a given memory |
| `check_past_failures` | Search past production failures relevant to current code |
| `export_memories` | Export memories as JSON or Markdown (optional scope filter) |
| `import_memories` | Import memories from JSON with near-duplicate detection |

## Commands

| Command | Description |
|---|---|
| Smart Memory: Refresh | Reload the memory tree view and sidebar |
| Smart Memory: Search Memories | Search memories by keyword |
| Smart Memory: Clear Outdated | Remove outdated (superseded) memories |
| Smart Memory: Export to File | Export all memories to a JSON or Markdown file |
| Smart Memory: Import from File | Import memories from a JSON file |

## Privacy

- **All data is stored locally** in `~/.smart-memory/memories.json`
- **Embeddings are computed locally** using the `Xenova/all-MiniLM-L6-v2` model (quantized, ~30 MB)
- **No network calls** are made by this extension
- **No API keys** are required
- **No telemetry** is collected

## Configuration

| Setting | Default | Description |
|---|---|
| `smart-memory.github.enabled` | `true` | Enable GitHub commit watcher for failure detection |

## License

MIT
