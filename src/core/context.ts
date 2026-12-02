import type { GeneratedFile } from './types.js';

/**
 * Adaptive context selection.
 *
 * The pipeline used to send the first 5 workspace files, truncated at 2500 chars
 * each — blind to relevance. That both wastes the budget on unrelated files and
 * starves the model of the file it actually needs. This module scores files
 * against the request and packs them into a token budget, so the model sees the
 * imports, types, and callers that matter.
 */

export interface ContextFile {
  filename: string;
  language: string;
  content: string;
  /** Why this file was chosen, for the trace. */
  reason: string;
  score: number;
  truncated: boolean;
}

export interface ContextSelection {
  files: ContextFile[];
  /** Files considered but dropped for budget. */
  dropped: string[];
  estimatedTokens: number;
  budget: number;
  strategy: string;
}

export interface ContextOptions {
  prompt: string;
  activeFilename?: string;
  activeCode?: string;
  projectFiles?: GeneratedFile[];
  /** Approximate token budget for context (default 6000). */
  budget?: number;
  /** Learned preference: always keep shared type files, even unnamed ones. */
  preferTypeFiles?: boolean;
}

/** Rough token estimate; good enough for budgeting, not for billing. */
export function estimateTokens(text: string): number {
  // ~4 characters per token is the usual English/code approximation.
  return Math.ceil(text.length / 4);
}

const IMPORT_PATTERNS = [
  /import\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g,
  /import\s+['"]([^'"]+)['"]/g,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
  /from\s+['"](\.[^'"]+)['"]/g,
];

/** Extracts module specifiers from a source file. */
export function extractImports(code: string): string[] {
  const found = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(code)) !== null) {
      if (match[1]) found.add(match[1]);
    }
  }
  return [...found];
}

function normalizePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\.(tsx?|jsx?|mjs|cjs|py|go|rs|java|cpp|c|sql)$/, '');
}

/**
 * Resolves a relative import against the workspace, trying the usual extensions
 * and /index files. Returns the matching filename when one exists.
 */
export function resolveImport(
  specifier: string,
  fromFilename: string,
  files: Array<{ filename: string }>
): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const fromDir = normalizePath(fromFilename).split('/').slice(0, -1);
  const parts = [...fromDir, ...specifier.split('/')];
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '..') stack.pop();
    else if (part !== '.' && part !== '') stack.push(part);
  }
  const target = normalizePath(stack.join('/'));
  const match = files.find((file) => {
    const candidate = normalizePath(file.filename);
    return candidate === target || candidate === `${target}/index` || candidate.endsWith(`/${target}`);
  });
  return match?.filename;
}

/** Identifiers in the prompt that look like code symbols (not prose words). */
function promptSymbols(prompt: string): string[] {
  const symbols = new Set<string>();
  // camelCase, PascalCase, snake_case, and quoted identifiers.
  const matches = prompt.match(/\b[a-zA-Z_$][\w$]*\b/g) ?? [];
  const stop = new Set([
    'the', 'a', 'an', 'and', 'or', 'but', 'for', 'with', 'from', 'this', 'that', 'these', 'those',
    'write', 'make', 'add', 'fix', 'use', 'using', 'create', 'build', 'implement', 'refactor',
    'please', 'should', 'would', 'could', 'need', 'want', 'into', 'about', 'when', 'what', 'where',
    'code', 'file', 'files', 'function', 'class', 'method', 'test', 'tests', 'error', 'bug',
    'api', 'app', 'component', 'page', 'server', 'client', 'type', 'types', 'value', 'return',
    'there', 'their', 'then', 'than', 'also', 'just', 'like', 'some', 'more', 'most', 'only',
    'have', 'has', 'had', 'can', 'will', 'not', 'are', 'was', 'were', 'been', 'being', 'does',
  ]);
  for (const match of matches) {
    if (match.length < 3) continue;
    if (stop.has(match.toLowerCase())) continue;
    // Ignore ordinary lowercase prose words; keep camelCase/PascalCase/snake_case.
    const looksLikeSymbol =
      /[A-Z]/.test(match.slice(1)) || /_/.test(match) || /^[A-Z]/.test(match) || match.length > 6;
    if (looksLikeSymbol) symbols.add(match);
  }
  return [...symbols];
}

function isTypeFile(filename: string): boolean {
  return /\.(d\.ts|types\.ts|types\.tsx)$/.test(filename) || /\/types?\//.test(filename);
}

/** Shared type declarations are useful even without an explicit reference. */
function isSharedTypes(filename: string): boolean {
  return /(^|\/)types?\.(ts|tsx)$/.test(filename) || /\.d\.ts$/.test(filename);
}

function isTestFile(filename: string): boolean {
  return /\.(test|spec)\.[jt]sx?$/.test(filename) || /(^|\/)__tests__\//.test(filename);
}

/**
 * Ranks workspace files by how likely they are to help with this request.
 * Deterministic and explainable: every chosen file carries its reason.
 */
export function selectContext(options: ContextOptions): ContextSelection {
  const budget = options.budget ?? 6000;
  const files = options.projectFiles ?? [];
  const activeKey = options.activeFilename;
  const activeCode = options.activeCode ?? '';

  const candidates = files.filter(
    (file) => file.filename !== activeKey && file.content.trim().length > 0
  );

  if (candidates.length === 0) {
    return { files: [], dropped: [], estimatedTokens: 0, budget, strategy: 'no-workspace-files' };
  }

  // Build the import edges once so scoring is cheap.
  const importsOfActive = new Set(
    extractImports(activeCode)
      .map((spec) => resolveImport(spec, activeKey ?? '', files))
      .filter((value): value is string => Boolean(value))
  );

  const symbols = promptSymbols(options.prompt);
  const promptLower = options.prompt.toLowerCase();

  const scored = candidates.map((file) => {
    let score = 0;
    const reasons: string[] = [];
    let relevant = false;

    if (importsOfActive.has(file.filename)) {
      score += 40;
      relevant = true;
      reasons.push('imported by the active file');
    }

    // Does this file import the active file? Then it is a caller and may break.
    const importsOfFile = extractImports(file.content);
    const referencesActive =
      activeKey &&
      importsOfFile.some((spec) => resolveImport(spec, file.filename, files) === activeKey);
    if (referencesActive) {
      score += 30;
      relevant = true;
      reasons.push('imports the active file');
    }

    const baseName = normalizePath(file.filename).split('/').pop() ?? '';
    if (baseName && promptLower.includes(baseName.toLowerCase())) {
      score += 25;
      relevant = true;
      reasons.push('named in the request');
    }

    const hitSymbols = symbols.filter(
      (symbol) => file.content.includes(symbol) || file.filename.includes(symbol)
    );
    if (hitSymbols.length > 0) {
      score += Math.min(20, hitSymbols.length * 5);
      relevant = true;
      reasons.push(`defines ${hitSymbols.slice(0, 3).join(', ')}`);
    }

    if (isTypeFile(file.filename)) {
      score += 8;
      // Learned preference from the evolution rules: shared types are habitually
      // needed even when the request does not name them explicitly.
      relevant = relevant || isSharedTypes(file.filename) || options.preferTypeFiles === true;
      reasons.push('shared type definitions');
    }

    if (isTestFile(file.filename) && activeKey) {
      const sourceBase = normalizePath(activeKey).split('/').pop() ?? '';
      if (normalizePath(file.filename).includes(sourceBase.split('.')[0] ?? '\u0000')) {
        score += 10;
        reasons.push('tests the active file');
      }
    }

    // Same directory as the active file is usually related.
    if (activeKey) {
      const dir = (name: string) => normalizePath(name).split('/').slice(0, -1).join('/');
      if (dir(file.filename) === dir(activeKey)) {
        score += 5;
        reasons.push('same directory');
      }
    }

    // Prefer smaller files when scores tie: but never let this bonus make an
    // irrelevant file look relevant, or every file in the workspace would be sent.
    if (relevant) score += Math.max(0, 5 - Math.floor(file.content.length / 4000));

    return { file, score, relevant, reason: reasons.join('; ') };
  });

  scored.sort((a, b) => b.score - a.score || a.file.filename.localeCompare(b.file.filename));

  const chosen: ContextFile[] = [];
  const dropped: string[] = [];
  let used = 0;

  for (const entry of scored) {
    if (!entry.relevant || entry.score <= 0) {
      dropped.push(entry.file.filename);
      continue;
    }
    const header = `// file: ${entry.file.filename}\n`;
    const remaining = budget - used - estimateTokens(header);
    if (remaining < 80) {
      dropped.push(entry.file.filename);
      continue;
    }

    // Give high scorers more room; keep a floor so a big file can still contribute.
    const allowanceChars = Math.max(600, Math.min(remaining * 4, 8000));
    const truncated = entry.file.content.length > allowanceChars;
    const content = truncated
      ? `${entry.file.content.slice(0, allowanceChars)}\n// ... truncated to fit the context budget`
      : entry.file.content;

    const tokens = estimateTokens(header + content);
    used += tokens;
    chosen.push({
      filename: entry.file.filename,
      language: entry.file.language,
      content,
      reason: entry.reason || 'general workspace context',
      score: entry.score,
      truncated,
    });
  }

  return {
    files: chosen,
    dropped,
    estimatedTokens: used,
    budget,
    strategy: chosen.length > 0 ? 'relevance-ranked' : 'nothing-relevant',
  };
}

/** Renders a selection as the prompt block the provider receives. */
export function renderContext(selection: ContextSelection): string {
  if (selection.files.length === 0) return '';
  return selection.files
    .map((file) => `// file: ${file.filename}\n${file.content}`)
    .join('\n\n');
}
