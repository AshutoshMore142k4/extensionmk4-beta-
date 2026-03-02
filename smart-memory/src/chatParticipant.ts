/**
 * Smart Memory Chat Participant (@memory).
 *
 * Middleware-first architecture:
 * 1. Classifies request complexity (trivial/medium/complex)
 * 2. Injects memory context proportional to complexity (0/~50/≤600 tokens)
 * 3. Extracts preferences via regex (zero LLM tokens for saves)
 * 4. Forwards conversation to the language model seamlessly
 *
 * Recall happens in our code — NOT via model tool calls.
 * Save happens via regex extraction — NOT via model tool calls.
 */
import * as vscode from 'vscode';
import { insertMemory, getAllMemories, getMemoryCount, deleteMemory, markOutdated, findMemoriesByContent, cosineSimilarity } from './database';
import { extractPreferences } from './preferenceExtractor';
import { autoTag } from './autoTag';
import { refreshCopilotInstructions, getCachedFactsBlock } from './workspaceInstructions';
import { loadTeamMemories } from './teamMemory';
import { summarizeAndSave } from './conversationSummarizer';
import { classifyRequest, type RequestComplexity } from './requestClassifier';
import { computeTier } from './tieredMemory';
import { getEmbedding } from './embeddings';
import type { MemoryStore, MemorySource } from './types';

const MAX_CONTEXT_TOKENS_COMPLEX = 600; // budget for full relevance-scored context
const MAX_CONTEXT_TOKENS_MEDIUM = 80;   // budget for cached facts only

// ── Embedding-based semantic search (for complex requests) ───────────
let _embeddingsAvailable = false;
let _embeddingsChecked = false;

async function tryEmbeddingSearch(
  store: MemoryStore,
  prompt: string,
  topK: number = 8
): Promise<Array<{ memory: import('./types').Memory; score: number }>> {
  if (_embeddingsChecked && !_embeddingsAvailable) return [];

  try {
    const queryEmb = await getEmbedding(prompt);
    _embeddingsAvailable = true;
    _embeddingsChecked = true;

    const memories = getAllMemories(store).filter(m => m.isLatest && m.embedding.length > 0);
    if (memories.length === 0) return [];

    const scored = memories.map(m => ({
      memory: m,
      score: cosineSimilarity(queryEmb, m.embedding),
    }));

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).filter(s => s.score > 0.3);
  } catch {
    _embeddingsChecked = true;
    _embeddingsAvailable = false;
    return [];
  }
}

// ── NL command patterns ──────────────────────────────────────────────
const NL_COMMANDS = {
  forget: /^(?:forget|remove|delete)\s+(?:that\s+)?(?:i\s+)?(?:(?:use|prefer|like|chose)\s+)?(.+)/i,
  whatKnow: /^what\s+(?:do\s+you\s+)?know\s+about\s+(.+)/i,
  listAll: /^(?:list|show)\s+(?:all\s+)?(?:my\s+)?memor(?:y|ies)/i,
  update: /^update\s+(?:my\s+)?(?:preference|memory)\s+(?:for|about)\s+(.+?)\s+to\s+(.+)/i,
  summarize: /^summarize?\s+(?:this\s+)?(?:conversation|chat|session)/i,
  brief: /^(?:generate|create|show)\s+(?:a\s+)?(?:project\s+)?brief/i,
  compact: /^compact\s+(?:my\s+)?memor(?:y|ies)/i,
};

/**
 * Handle natural language memory management commands.
 * Returns true if the prompt was a NL command (handled), false otherwise.
 */
async function handleNLCommand(
  prompt: string,
  store: MemoryStore,
  response: vscode.ChatResponseStream,
  chatContext: vscode.ChatContext,
  onChanged: () => void,
  token: vscode.CancellationToken
): Promise<boolean> {
  // --- FORGET ---
  let match = prompt.match(NL_COMMANDS.forget);
  if (match) {
    const target = match[1].trim();
    const found = findMemoriesByContent(store, target);
    if (found.length === 0) {
      response.markdown(`No memories found matching "${target}".`);
    } else {
      for (const m of found.slice(0, 3)) {
        markOutdated(store, m.id);
      }
      onChanged();
      refreshCopilotInstructions(store).catch(() => {});
      response.markdown(`Forgot ${Math.min(found.length, 3)} memory(ies) matching "${target}".`);
    }
    return true;
  }

  // --- WHAT DO YOU KNOW ---
  match = prompt.match(NL_COMMANDS.whatKnow);
  if (match) {
    const topic = match[1].trim().toLowerCase();
    const all = getAllMemories(store).filter(m => m.isLatest);
    const team = loadTeamMemories();
    const relevant = [...team, ...all].filter(m =>
      m.content.toLowerCase().includes(topic) ||
      m.tags.some(t => t.toLowerCase().includes(topic))
    );

    if (relevant.length === 0) {
      response.markdown(`I don't have any memories about "${match[1].trim()}".`);
    } else {
      const lines = relevant.map(m => {
        const badge = m.tags.includes('#team') ? ' 👥' : '';
        const src = m.source ? ` _(${m.source.type})_` : '';
        return `- ${m.content}${badge}${src}`;
      });
      response.markdown(`Found ${relevant.length} memory(ies) about "${match[1].trim()}":\n\n${lines.join('\n')}`);
    }
    return true;
  }

  // --- LIST ALL ---
  if (NL_COMMANDS.listAll.test(prompt)) {
    const all = getAllMemories(store).filter(m => m.isLatest);
    const team = loadTeamMemories();
    if (all.length === 0 && team.length === 0) {
      response.markdown('No memories saved yet.');
    } else {
      const lines: string[] = [];
      if (team.length > 0) {
        lines.push('**Team Memories** 👥\n');
        for (const m of team) lines.push(`- ${m.content}`);
        lines.push('');
      }
      lines.push(`**Personal Memories** (${all.length})\n`);
      for (const m of all.slice(0, 30)) {
        const tags = m.tags.length ? ` ${m.tags.join(' ')}` : '';
        lines.push(`- [${m.id}] ${m.content}${tags}`);
      }
      if (all.length > 30) lines.push(`\n_...and ${all.length - 30} more_`);
      response.markdown(lines.join('\n'));
    }
    return true;
  }

  // --- UPDATE ---
  match = prompt.match(NL_COMMANDS.update);
  if (match) {
    const topic = match[1].trim();
    const newValue = match[2].trim();
    const found = findMemoriesByContent(store, topic);
    if (found.length > 0) {
      for (const m of found.slice(0, 2)) markOutdated(store, m.id);
    }
    const tags = autoTag(newValue);
    const source: MemorySource = { type: 'chat', timestamp: new Date().toISOString() };
    insertMemory(store, newValue, [], 'explicit', 'global', [...tags, '#preference'], source, 7);
    onChanged();
    refreshCopilotInstructions(store).catch(() => {});
    response.markdown(`Updated: "${newValue}" ${found.length > 0 ? `(replaced ${found.length} older memory)` : '(saved as new)'}`);
    return true;
  }

  // --- SUMMARIZE ---
  if (NL_COMMANDS.summarize.test(prompt)) {
    const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    for (const turn of chatContext.history) {
      if (turn instanceof vscode.ChatRequestTurn) {
        turns.push({ role: 'user', text: turn.prompt });
      } else if (turn instanceof vscode.ChatResponseTurn) {
        let text = '';
        for (const part of turn.response) {
          if (part instanceof vscode.ChatResponseMarkdownPart) text += part.value.value;
        }
        if (text) turns.push({ role: 'assistant', text });
      }
    }
    turns.push({ role: 'user', text: prompt });

    if (turns.length < 4) {
      response.markdown('Not enough conversation to summarize yet. Keep chatting!');
      return true;
    }

    response.markdown('Summarizing conversation...\n\n');
    const saved = await summarizeAndSave(store, turns, onChanged, undefined, token);
    if (saved.length > 0) {
      response.markdown(`Extracted ${saved.length} key takeaway(s):\n\n${saved.map(s => `- 💾 ${s}`).join('\n')}`);
    } else {
      response.markdown('No new memorable facts found in this conversation.');
    }
    return true;
  }

  return false;
}

/**
 * Build memory context block proportional to request complexity.
 *
 * | Complexity | Strategy                              | Token budget |
 * |------------|---------------------------------------|-------------|
 * | trivial    | Empty string — zero overhead          | 0           |
 * | medium     | Cached facts block (precomputed)      | ~80         |
 * | complex    | Full relevance search + embeddings    | ≤600        |
 */
async function buildMemoryContext(
  store: MemoryStore,
  prompt: string,
  complexity: RequestComplexity
): Promise<string> {
  // Trivial: zero overhead
  if (complexity === 'trivial') return '';

  // Medium: return the cached facts block (precomputed on memory change)
  if (complexity === 'medium') {
    const cached = getCachedFactsBlock();
    return cached || '';
  }

  // Complex: full relevance-scored search
  const personal = getAllMemories(store).filter(m => m.isLatest);
  const team = loadTeamMemories();
  const all = [...team, ...personal];
  if (all.length === 0) return '';

  // Try embedding-based search first (best quality)
  const embeddingResults = await tryEmbeddingSearch(store, prompt);

  const queryWords = prompt.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  const now = Date.now();

  const scored = all.map(m => {
    const lower = m.content.toLowerCase();
    const tagStr = m.tags.join(' ').toLowerCase();

    // Keyword match score
    const keywordScore = queryWords.filter(w => lower.includes(w) || tagStr.includes(w)).length;

    // Embedding score bonus (if available)
    const embMatch = embeddingResults.find(e => e.memory.id === m.id);
    const embeddingBonus = embMatch ? embMatch.score * 8 : 0;

    // Recency bonus
    const ageMs = now - new Date(m.createdAt).getTime();
    const ageDays = ageMs / (1000 * 60 * 60 * 24);
    const recencyBonus = ageDays < 1 ? 3 : ageDays < 7 ? 2 : ageDays < 30 ? 1 : 0;

    // Usage bonus
    const usageBonus = Math.min(m.recallCount, 5);

    // Tag bonuses
    const prefBonus = m.tags.includes('#preference') ? 2 : 0;
    const antiBonus = (m.tags.includes('#anti-pattern') || m.tags.includes('#negative')) ? 3 : 0;
    const importanceBonus = ((m.importance ?? 5) - 5) / 2;
    const teamBonus = m.tags.includes('#team') ? 2 : 0;

    // Tier penalty for cold memories
    const tier = computeTier(m);
    const tierMult = tier === 'hot' ? 1.0 : tier === 'warm' ? 0.9 : 0.7;

    const totalScore = (keywordScore * 3 + embeddingBonus + recencyBonus + usageBonus +
      prefBonus + antiBonus + importanceBonus + teamBonus) * tierMult;
    return { memory: m, score: totalScore };
  });

  scored.sort((a, b) => b.score - a.score);

  const lines: string[] = [];
  let tokens = 0;
  for (const { memory } of scored) {
    const line = `- ${memory.content}`;
    const est = Math.ceil(line.length / 4);
    if (tokens + est > MAX_CONTEXT_TOKENS_COMPLEX) break;
    lines.push(line);
    tokens += est;
  }

  return lines.length > 0 ? lines.join('\n') : '';
}

export function registerChatParticipant(
  context: vscode.ExtensionContext,
  getStore: () => MemoryStore | null,
  onMemoryChanged: () => void
): void {
  if (!vscode.chat?.createChatParticipant) {
    console.warn('Smart Memory: Chat participant API not available');
    return;
  }

  const handler: vscode.ChatRequestHandler = async (
    request,
    chatContext,
    response,
    token
  ) => {
    const store = getStore();

    // --- 0. Handle natural language memory commands ---
    if (store) {
      const handled = await handleNLCommand(request.prompt, store, response, chatContext, onMemoryChanged, token);
      if (handled) return;
    }

    // --- 1. Extract & save preferences from user message ---
    const extracted = extractPreferences(request.prompt);
    const saved: string[] = [];

    if (store && extracted.length > 0) {
      const existing = getAllMemories(store).filter(m => m.isLatest);

      for (const fact of extracted) {
        const isDuplicate = existing.some(m => {
          const a = m.content.toLowerCase();
          const b = fact.content.toLowerCase();
          return a === b || a.includes(b) || b.includes(a);
        });

        if (!isDuplicate) {
          const allTags = [...new Set([...fact.tags, ...autoTag(fact.content)])];
          const source: MemorySource = { type: 'chat', timestamp: new Date().toISOString() };
          insertMemory(store, fact.content, [], fact.type, 'global', allTags, source);
          saved.push(fact.content);
        }
      }

      if (saved.length > 0) {
        onMemoryChanged();
        // Also refresh copilot-instructions.md so non-@memory chats see updated memories
        refreshCopilotInstructions(store).catch(() => {});
        // Minimal, non-intrusive indicator
        response.markdown(`> 💾 ${saved.join(' · ')}\n\n`);
      }
    }

    // --- 2. Build memory context proportional to request complexity ---
    const complexity = classifyRequest(request.prompt);
    let memoryBlock = '';
    if (store) {
      const ctx = await buildMemoryContext(store, request.prompt, complexity);
      if (ctx) {
        memoryBlock =
          '\n\n<developer_context>\n' +
          'These are the developer\'s saved preferences and project facts. ' +
          'Always respect these. Do not contradict them unless asked.\n' +
          ctx +
          '\n</developer_context>';
      }
    }

    // --- 3. Forward to language model ---
    let models: vscode.LanguageModelChat[];
    try {
      models = await vscode.lm.selectChatModels();
    } catch {
      if (saved.length > 0) response.markdown('Preferences saved!');
      else response.markdown('No language model available.');
      return;
    }

    if (models.length === 0) {
      if (saved.length > 0) response.markdown('Preferences saved!');
      else response.markdown('No language model available.');
      return;
    }

    const model = models[0];
    const messages: vscode.LanguageModelChatMessage[] = [];

    // System message: respect memories, no tool-call instructions
    messages.push(
      vscode.LanguageModelChatMessage.User(
        'You are a helpful coding assistant. ' +
        'The <developer_context> block below (if present) contains the user\'s known preferences. ' +
        'ALWAYS respect these preferences in your code and suggestions. ' +
        'Do not mention the context system unless the user asks about it.' +
        memoryBlock
      )
    );

    // Include prior turns
    for (const turn of chatContext.history) {
      if (turn instanceof vscode.ChatRequestTurn) {
        messages.push(vscode.LanguageModelChatMessage.User(turn.prompt));
      } else if (turn instanceof vscode.ChatResponseTurn) {
        let text = '';
        for (const part of turn.response) {
          if (part instanceof vscode.ChatResponseMarkdownPart) {
            text += part.value.value;
          }
        }
        if (text) messages.push(vscode.LanguageModelChatMessage.Assistant(text));
      }
    }

    // Current user message (no memoryBlock here — it's in the system message)
    messages.push(vscode.LanguageModelChatMessage.User(request.prompt));

    try {
      const chatResponse = await model.sendRequest(messages, {}, token);
      for await (const chunk of chatResponse.text) {
        response.markdown(chunk);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('cancelled')) return;
      response.markdown(`Error: ${(err as Error).message}`);
    }
  };

  const participant = vscode.chat.createChatParticipant(
    'smart-memory.chat',
    handler
  );
  participant.iconPath = new vscode.ThemeIcon('brain');

  context.subscriptions.push(participant);
  console.log('Smart Memory: @memory chat participant registered');
}
