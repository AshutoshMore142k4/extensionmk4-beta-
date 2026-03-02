/**
 * Request classifier for Smart Memory middleware.
 *
 * Classifies incoming prompts into complexity tiers so the middleware
 * can inject the right amount of memory context:
 *
 * | Tier     | Injection                              | Tokens overhead |
 * |----------|----------------------------------------|-----------------|
 * | trivial  | Nothing extra                          | 0               |
 * | medium   | Cached facts block (~50-80 tokens)     | ~50-80          |
 * | complex  | Full relevance-scored context (≤600)   | ~200-600        |
 */

export type RequestComplexity = 'trivial' | 'medium' | 'complex';

// Trivial patterns — short commands, formatting, etc.
const TRIVIAL_PATTERNS = [
  /^(?:fix|rename|format|indent|sort|remove|delete|add|move|swap)\s/i,
  /^(?:hi|hello|hey|thanks|ok|yes|no|sure|got it|done)\s*[.!]?$/i,
  /^(?:what(?:'s| is) (?:this|that)\??)/i,
  /^\/\w+/,  // slash commands
];

// Complex patterns — architecture, preference, decision-making
const COMPLEX_PATTERNS = [
  /\bshould (?:I|we)\b/i,
  /\bwhich (?:one|library|framework|tool|approach|pattern)\b/i,
  /\bhow (?:to|should|do I|do we) (?:set up|configure|architect|structure|organize|design)\b/i,
  /\bprefer|preference|instead of|better than|vs\b/i,
  /\bchoose|decide|compare|trade.?off|pros? (?:and|&) cons?\b/i,
  /\barchitect|migration|refactor entire|restructure|redesign\b/i,
  /\bremember (?:that|this)|don't forget|save (?:this|that)|note (?:that|this)\b/i,
  /\bwhat do you (?:know|remember)\b/i,
  /\bmy (?:preference|stack|setup|workflow|convention)\b/i,
  /\bset up (?:a|the|my)\b/i,
];

/**
 * Classify a user prompt into a complexity tier.
 * Pure heuristics — zero LLM tokens.
 */
export function classifyRequest(prompt: string): RequestComplexity {
  const trimmed = prompt.trim();

  // Very short messages are trivial
  if (trimmed.length < 30) {
    // Unless they match complex patterns
    if (COMPLEX_PATTERNS.some(p => p.test(trimmed))) return 'complex';
    return 'trivial';
  }

  // Check trivial patterns first
  if (TRIVIAL_PATTERNS.some(p => p.test(trimmed))) return 'trivial';

  // Check complex patterns
  if (COMPLEX_PATTERNS.some(p => p.test(trimmed))) return 'complex';

  // Multi-sentence or long prompts lean complex
  const sentences = trimmed.split(/[.!?]\s+/).length;
  if (sentences >= 3 || trimmed.length > 200) return 'complex';

  // Default: medium
  return 'medium';
}
