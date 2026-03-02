/**
 * Preference & keyword extractor.
 * Scans user chat messages for preference statements, tech decisions,
 * and keywords — returns extracted facts to auto-save as memories.
 */

export interface ExtractedFact {
  content: string;
  tags: string[];
  type: 'explicit' | 'derived';
}

interface PatternRule {
  regex: RegExp;
  extract: (match: RegExpMatchArray) => string | null;
  tags: string[];
}

const PREFERENCE_PATTERNS: PatternRule[] = [
  // Direct save: "remember that X", "save this: X", "don't forget X"
  {
    regex: /\b(?:remember\s+that|save\s+(?:this|that)|don'?t\s+forget)\s*:?\s+(.{5,})/i,
    extract: (m) => m[1].trim().replace(/[.!]+$/, ''),
    tags: ['#explicit-save'],
  },
  // "I prefer X over Y"
  {
    regex: /\bi\s+prefer\s+(.+?)\s+over\s+(.+?)(?:\s*[.,!;]|$)/i,
    extract: (m) => `Prefers ${m[1].trim()} over ${m[2].trim()}`,
    tags: ['#preference'],
  },
  // "use X instead of Y"
  {
    regex: /\buse\s+(.+?)\s+instead\s+of\s+(.+?)(?:\s*[.,!;]|$)/i,
    extract: (m) => `Prefers ${m[1].trim()} over ${m[2].trim()}`,
    tags: ['#preference'],
  },
  // "X is better than Y"
  {
    regex: /\b(.{2,25})\s+is\s+better\s+than\s+(.{2,25})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Prefers ${m[1].trim()} over ${m[2].trim()}`,
    tags: ['#preference'],
  },
  // "I prefer X" (no "over")
  {
    regex: /\bi\s+prefer\s+(.{2,60})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Prefers ${m[1].trim()}`,
    tags: ['#preference'],
  },
  // "I always use / I use X"
  {
    regex: /\bi\s+(?:always\s+)?use\s+(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Uses ${m[1].trim()}`,
    tags: ['#tooling'],
  },
  // "don't use / never use / avoid X"
  {
    regex: /\b(?:don'?t|never|avoid)\s+(?:use\s+)?(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Avoids ${m[1].trim()}`,
    tags: ['#preference'],
  },
  // "I like / I love X"
  {
    regex: /\bi\s+(?:like|love)\s+(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Likes ${m[1].trim()}`,
    tags: ['#preference'],
  },
  // "I chose / picked / selected / went with X"
  {
    regex: /\bi\s+(?:chose|picked|selected|went\s+with)\s+(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Chose ${m[1].trim()}`,
    tags: ['#decision'],
  },
  // "switch to / migrate to / moving to X"
  {
    regex: /\b(?:switch(?:ing)?|migrat(?:e|ing)|mov(?:e|ing))\s+to\s+(.{2,40})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Switching to ${m[1].trim()}`,
    tags: ['#decision'],
  },
  // "my stack/setup/project uses X"
  {
    regex: /\b(?:my|our)\s+(?:stack|setup|config|project|app|codebase)\s+(?:is|uses|includes|has)\s+(.{2,60})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Project uses ${m[1].trim()}`,
    tags: ['#stack'],
  },
  // "we use X" / "the project uses X"
  {
    regex: /\b(?:we|the\s+project|this\s+project)\s+(?:use|uses)\s+(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Project uses ${m[1].trim()}`,
    tags: ['#stack'],
  },
  // "built with / building with / made with X"
  {
    regex: /\b(?:built|building|made)\s+(?:with|using|in)\s+(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Built with ${m[1].trim()}`,
    tags: ['#stack'],
  },
  // "I want X" / "I need X"
  {
    regex: /\bi\s+(?:want|need)\s+(.{2,50})(?:\s*[.,!;]|$)/i,
    extract: (m) => `Wants ${m[1].trim()}`,
    tags: ['#preference'],
  },
];

// Trivial messages to skip
const SKIP_PATTERNS = [
  /^(?:hi|hello|hey|thanks?|thank\s*you|ok(?:ay)?|yes|no|sure|got\s*it|yep|nope|yeah|nah|lgtm|nice|cool)\s*[.!?]?\s*$/i,
];

// Known tech terms for keyword-level extraction
const TECH_TERMS = new Set([
  'react', 'vue', 'angular', 'svelte', 'solid', 'qwik', 'preact',
  'next', 'nextjs', 'nuxt', 'remix', 'astro', 'gatsby', 'sveltekit',
  'typescript', 'javascript', 'python', 'rust', 'go', 'golang', 'java', 'kotlin',
  'cpp', 'csharp', 'swift', 'ruby', 'php', 'scala', 'elixir', 'dart', 'flutter',
  'tailwind', 'tailwindcss', 'bootstrap', 'sass', 'scss',
  'node', 'nodejs', 'deno', 'bun',
  'postgresql', 'postgres', 'mysql', 'mongodb', 'redis', 'sqlite', 'dynamodb', 'supabase', 'firebase',
  'docker', 'kubernetes', 'aws', 'azure', 'gcp', 'vercel', 'netlify', 'cloudflare',
  'pnpm', 'npm', 'yarn',
  'jest', 'vitest', 'mocha', 'cypress', 'playwright', 'pytest',
  'express', 'fastify', 'koa', 'hono', 'fastapi', 'flask', 'django', 'spring',
  'prisma', 'drizzle', 'typeorm', 'sequelize', 'sqlalchemy', 'mongoose',
  'vite', 'webpack', 'esbuild', 'rollup', 'turbopack', 'parcel',
  'graphql', 'trpc', 'grpc',
  'zustand', 'redux', 'jotai', 'recoil', 'mobx', 'pinia',
  'eslint', 'prettier', 'biome',
  'storybook', 'zod', 'yup',
  'nginx', 'caddy', 'terraform', 'pulumi', 'ansible',
  'github', 'gitlab', 'bitbucket',
  'linux', 'ubuntu', 'macos', 'windows',
]);

// Multi-word tech terms checked separately
const MULTI_WORD_TERMS = [
  'next.js', 'vue.js', 'node.js', 'c++', 'c#', 'react native',
  'github actions', 'google cloud', 'sql server', 'visual studio',
  'vs code', 'styled components', 'css modules', 'material ui',
];

/**
 * Extract preference statements and tech keywords from a user's chat message.
 * Returns facts ready to save as memories.
 */
export function extractPreferences(text: string): ExtractedFact[] {
  const trimmed = text.trim();
  if (trimmed.length < 5) return [];

  // Skip trivial messages
  for (const skip of SKIP_PATTERNS) {
    if (skip.test(trimmed)) return [];
  }

  const facts: ExtractedFact[] = [];
  const seen = new Set<string>();

  // --- Level 1: Pattern-based preference extraction ---
  for (const pattern of PREFERENCE_PATTERNS) {
    const match = trimmed.match(pattern.regex);
    if (match) {
      const content = pattern.extract(match);
      if (content && content.length >= 5) {
        const key = content.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          facts.push({
            content,
            tags: [...pattern.tags, '#auto-extracted'],
            type: 'explicit',
          });
        }
      }
    }
  }

  // --- Level 2: Tech keyword extraction (fallback if no patterns matched) ---
  if (facts.length === 0 && trimmed.length > 15) {
    const words = trimmed.toLowerCase().split(/[\s,;:!?.()[\]{}'"]+/);
    const techFound: string[] = [];

    for (const word of words) {
      if (word.length > 1 && TECH_TERMS.has(word) && !techFound.includes(word)) {
        techFound.push(word);
      }
    }

    // Check multi-word terms
    const lower = trimmed.toLowerCase();
    for (const term of MULTI_WORD_TERMS) {
      if (lower.includes(term) && !techFound.includes(term)) {
        techFound.push(term);
      }
    }

    if (techFound.length > 0) {
      // Summarize as a context memory
      const summary = trimmed.length > 200 ? trimmed.slice(0, 200) + '...' : trimmed;
      facts.push({
        content: summary,
        tags: ['#auto-extracted', ...techFound.map(t => `#${t}`)],
        type: 'derived',
      });
    }
  }

  return facts;
}
