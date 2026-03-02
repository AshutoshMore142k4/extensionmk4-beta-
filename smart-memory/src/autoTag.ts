/**
 * Rule-based auto-tagger.
 * Scans memory content against keyword patterns and returns matching tags.
 * No LLM needed — pure regex matching.
 */

const TAG_RULES: { pattern: RegExp; tag: string }[] = [
  { pattern: /\b(prefer|prefers|preference|always use|instead of)\b/i, tag: '#preference' },
  // Anti-pattern / negative memory detection (high priority)
  { pattern: /\b(never use|don'?t use|avoid|do not use|stop using|banned|forbidden|deprecated)\b/i, tag: '#anti-pattern' },
  { pattern: /\b(never|don'?t|shouldn'?t|must not|do not)\b/i, tag: '#negative' },
  { pattern: /\b(typescript|\.tsx?)\b/i, tag: '#typescript' },
  { pattern: /\b(javascript|\.jsx?)\b/i, tag: '#javascript' },
  { pattern: /\b(python|\.py)\b/i, tag: '#python' },
  { pattern: /\b(rust|\.rs)\b/i, tag: '#rust' },
  { pattern: /\b(go|golang|\.go)\b/i, tag: '#go' },
  { pattern: /\b(react|next\.?js|remix)\b/i, tag: '#react' },
  { pattern: /\b(vue|nuxt)\b/i, tag: '#vue' },
  { pattern: /\b(angular)\b/i, tag: '#angular' },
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

/**
 * Auto-detect tags from memory content using keyword pattern matching.
 * @param content - The memory content string to analyze
 * @returns Array of tag strings (e.g. ['#preference', '#typescript'])
 */
export function autoTag(content: string): string[] {
  const tags = new Set<string>();
  for (const rule of TAG_RULES) {
    if (rule.pattern.test(content)) tags.add(rule.tag);
  }
  return [...tags];
}
