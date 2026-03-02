---
applyTo: "**"
---

## Smart Memory — Developer Context

The Smart Memory extension automatically manages developer preferences.
Context is pre-injected — you do not need to call any tools to access it.

Available tools (use only when explicitly asked by the user):
- `#save_memory` — Save a preference or fact (use when user says "remember this")
- `#recall_memory` — Search memories (use when user asks "what do you know about X")

Preferences are saved automatically by the extension — no tool calls needed for routine saves.
