/**
 * Conversation Summarizer — extracts key takeaways from multi-turn
 * chat conversations and saves them as high-value memories.
 *
 * Uses the VS Code language model API to summarize, then saves
 * the resulting facts as derived memories with provenance.
 */
import * as vscode from 'vscode';
import { insertMemory, getAllMemories } from './database';
import { autoTag } from './autoTag';
import type { MemoryStore, MemorySource } from './types';

const SUMMARIZE_PROMPT = `You are a memory extraction system. Analyze the following conversation and extract 2-5 key facts that a developer would want to remember for future work.

Rules:
- Each fact should be 1 sentence, concise and actionable
- Focus on: decisions made, bugs fixed, preferences stated, architecture choices, lessons learned
- Skip trivial chatter, greetings, or already well-known facts
- Format: Return ONLY a JSON array of strings, no markdown or explanation

Example output:
["Auth uses JWT with 15min expiry and refresh tokens", "Fixed CORS issue by adding proxy config to vite.config.ts"]

Conversation:
`;

/**
 * Summarize a conversation (array of {role, text} turns) into memory-worthy facts.
 * Returns the extracted facts as strings.
 */
export async function summarizeConversation(
  turns: Array<{ role: 'user' | 'assistant'; text: string }>,
  token?: vscode.CancellationToken
): Promise<string[]> {
  if (turns.length < 3) return []; // Too short to summarize

  let models: vscode.LanguageModelChat[];
  try {
    models = await vscode.lm.selectChatModels();
  } catch {
    return [];
  }
  if (models.length === 0) return [];

  const model = models[0];
  const conversationText = turns
    .map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.text}`)
    .join('\n\n');

  // Truncate if too long (keep last portion for relevance)
  const maxChars = 8000;
  const truncated = conversationText.length > maxChars
    ? '...\n' + conversationText.slice(-maxChars)
    : conversationText;

  const messages = [
    vscode.LanguageModelChatMessage.User(SUMMARIZE_PROMPT + truncated),
  ];

  try {
    const response = await model.sendRequest(messages, {}, token ?? new vscode.CancellationTokenSource().token);
    let fullText = '';
    for await (const chunk of response.text) {
      fullText += chunk;
    }

    // Parse JSON array from response
    const jsonMatch = fullText.match(/\[[\s\S]*?\]/);
    if (!jsonMatch) return [];

    const facts: string[] = JSON.parse(jsonMatch[0]);
    return facts.filter(f => typeof f === 'string' && f.length > 10 && f.length < 300);
  } catch {
    return [];
  }
}

/**
 * Summarize conversation turns and save extracted facts as derived memories.
 */
export async function summarizeAndSave(
  store: MemoryStore,
  turns: Array<{ role: 'user' | 'assistant'; text: string }>,
  onChanged: () => void,
  conversationId?: string,
  token?: vscode.CancellationToken
): Promise<string[]> {
  const facts = await summarizeConversation(turns, token);
  if (facts.length === 0) return [];

  const existing = getAllMemories(store).filter(m => m.isLatest);
  const saved: string[] = [];

  for (const fact of facts) {
    // Dedup
    const isDuplicate = existing.some(m => {
      const a = m.content.toLowerCase();
      const b = fact.toLowerCase();
      return a === b || a.includes(b) || b.includes(a);
    });

    if (!isDuplicate) {
      const tags = autoTag(fact);
      const source: MemorySource = {
        type: 'chat',
        conversation: conversationId,
        timestamp: new Date().toISOString(),
      };
      insertMemory(store, fact, [], 'derived', 'global', tags, source, 6);
      saved.push(fact);
    }
  }

  if (saved.length > 0) onChanged();
  return saved;
}
