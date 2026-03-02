/**
 * Auto-Context Capture — scans key project files on workspace open
 * and saves workspace-scoped derived memories with #auto-context tag.
 *
 * Runs once per workspace (tracked via capturedWorkspaces in the store).
 * Never saves secrets, API keys, or raw file contents.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { initDb, insertMemory, reloadDb, persistStore } from './database';
import type { MemoryStore } from './types';

/** Quick workspace scope hash (same logic as memoryServer / githubWatcher). */
function wsScope(name: string): string {
  return crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
}

/* ------------------------------------------------------------------ */

/**
 * Run auto-context capture for the current workspace.
 * Intended to be called once during activation.
 */
export async function captureAutoContext(): Promise<void> {
  const wsFolder = vscode.workspace.workspaceFolders?.[0];
  if (!wsFolder) return;

  const store = reloadDb() || (await initDb());
  const scope = wsScope(wsFolder.name);

  // Track which workspaces have been captured
  const captured: string[] = (store as any).capturedWorkspaces ?? [];
  if (captured.includes(scope)) return; // already scanned
  
  const root = wsFolder.uri.fsPath;
  const facts: string[] = [];

  try { facts.push(...extractPackageJson(root)); } catch { /* skip */ }
  try { facts.push(...extractTsConfig(root)); } catch { /* skip */ }
  try { facts.push(...extractDockerfile(root)); } catch { /* skip */ }
  try { facts.push(...extractEnvExample(root)); } catch { /* skip */ }
  try { facts.push(...extractReadme(root)); } catch { /* skip */ }
  try { facts.push(...extractGitHubWorkflows(root)); } catch { /* skip */ }

  if (facts.length === 0) return;

  // Save each fact as a derived memory
  for (const fact of facts) {
    insertMemory(
      store,
      fact,
      [],                  // empty embedding — backfilled by MCP server
      'derived',
      scope,
      ['#auto-context']
    );
  }

  // Mark workspace as captured
  (store as any).capturedWorkspaces = [...captured, scope];
  persistStore();

  console.log(`Smart Memory: auto-context captured ${facts.length} fact(s) for ${wsFolder.name}`);
}

/* ------------------------------------------------------------------ */
/* Extractors                                                          */
/* ------------------------------------------------------------------ */

function extractPackageJson(root: string): string[] {
  const filePath = path.join(root, 'package.json');
  if (!fs.existsSync(filePath)) return [];
  const pkg = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const facts: string[] = [];

  // Project name
  if (pkg.name) facts.push(`Project name: ${pkg.name}`);

  // Frameworks from dependencies
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  const frameworks: string[] = [];
  const knownFrameworks: Record<string, string> = {
    'next': 'Next.js',
    'react': 'React',
    'vue': 'Vue',
    'nuxt': 'Nuxt',
    'svelte': 'Svelte',
    '@angular/core': 'Angular',
    'express': 'Express',
    'fastify': 'Fastify',
    'hono': 'Hono',
    'nest': 'NestJS',
    '@nestjs/core': 'NestJS',
    'tailwindcss': 'Tailwind CSS',
    'prisma': 'Prisma',
    'drizzle-orm': 'Drizzle ORM',
    'vitest': 'Vitest',
    'jest': 'Jest',
    'playwright': 'Playwright',
  };
  for (const [dep, label] of Object.entries(knownFrameworks)) {
    if (allDeps[dep]) {
      const ver = allDeps[dep].replace(/[\^~>=<]/g, '').split('.')[0];
      frameworks.push(`${label} ${ver}`);
    }
  }
  if (frameworks.length > 0) {
    facts.push(`Project uses ${frameworks.join(', ')}`);
  }

  // Package manager hint
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) facts.push('Package manager: pnpm');
  else if (fs.existsSync(path.join(root, 'yarn.lock'))) facts.push('Package manager: yarn');
  else if (fs.existsSync(path.join(root, 'bun.lockb'))) facts.push('Package manager: bun');
  else if (fs.existsSync(path.join(root, 'package-lock.json'))) facts.push('Package manager: npm');

  return facts;
}

function extractTsConfig(root: string): string[] {
  const filePath = path.join(root, 'tsconfig.json');
  if (!fs.existsSync(filePath)) return [];
  // tsconfig may have comments — strip them
  const raw = fs.readFileSync(filePath, 'utf-8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  try {
    const config = JSON.parse(raw);
    const co = config.compilerOptions || {};
    const parts: string[] = [];
    if (co.target) parts.push(`target: ${co.target}`);
    if (co.module) parts.push(`module: ${co.module}`);
    if (co.strict === true) parts.push('strict mode');
    if (co.jsx) parts.push(`jsx: ${co.jsx}`);
    if (parts.length > 0) return [`TypeScript config: ${parts.join(', ')}`];
  } catch { /* ignore */ }
  return [];
}

function extractDockerfile(root: string): string[] {
  const filePath = path.join(root, 'Dockerfile');
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, 'utf-8').split('\n');
  const facts: string[] = [];
  for (const line of lines) {
    const fromMatch = line.match(/^FROM\s+(\S+)/i);
    if (fromMatch) facts.push(`Docker base image: ${fromMatch[1]}`);
    const exposeMatch = line.match(/^EXPOSE\s+(.+)/i);
    if (exposeMatch) facts.push(`Docker exposed port(s): ${exposeMatch[1].trim()}`);
  }
  return facts;
}

function extractEnvExample(root: string): string[] {
  const candidates = ['.env.example', '.env.sample', '.env.template'];
  for (const name of candidates) {
    const filePath = path.join(root, name);
    if (!fs.existsSync(filePath)) continue;
    const lines = fs.readFileSync(filePath, 'utf-8')
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('#'));
    const varNames = lines
      .map((l) => l.split('=')[0].trim())
      .filter(Boolean);
    if (varNames.length > 0) {
      return [`Environment variables (${name}): ${varNames.join(', ')}`];
    }
  }
  return [];
}

function extractReadme(root: string): string[] {
  const filePath = path.join(root, 'README.md');
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, 'utf-8')
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, 3);
  if (lines.length === 0) return [];
  // Strip markdown heading markers
  const desc = lines.map((l) => l.replace(/^#+\s*/, '')).join(' ').substring(0, 200);
  return [`Project description: ${desc}`];
}

function extractGitHubWorkflows(root: string): string[] {
  const wfDir = path.join(root, '.github', 'workflows');
  if (!fs.existsSync(wfDir)) return [];
  const facts: string[] = [];
  try {
    const files = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
    for (const file of files.slice(0, 3)) {
      const raw = fs.readFileSync(path.join(wfDir, file), 'utf-8');
      const nameMatch = raw.match(/^name:\s*(.+)/m);
      const triggerMatch = raw.match(/^on:\s*(.+)/m);
      const parts: string[] = [];
      if (nameMatch) parts.push(nameMatch[1].trim());
      if (triggerMatch) parts.push(`triggers: ${triggerMatch[1].trim()}`);
      if (parts.length > 0) facts.push(`CI workflow (${file}): ${parts.join(', ')}`);
    }
  } catch { /* ignore */ }
  return facts;
}
