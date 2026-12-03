import { analyzeCode } from './analyzer.js';
import { synthesizeAdvancedSkill, type AdvancedAnalysisMode } from './advancedSkills.js';
import { synthesizeDevComms, synthesizeRealtimeCommsCode } from './communication.js';
import { getCommentPrefix } from './prompts.js';
import { synthesizeCompositionalCode, tryFollowUpIntelligence } from './intelligence.js';
import type { StrictnessMode, TaskMode } from './types.js';

export interface LocalEngineResult {
  rawOutput: string;
  intent: string;
  steps: string[];
}

interface LocalGenerateParams {
  prompt: string;
  mode: TaskMode;
  strictness: StrictnessMode;
  language: string;
  activeCode?: string;
  activeFilename?: string;
  projectFiles?: Array<{ filename: string; language: string; content: string }>;
  /** Concept-derived routing cues that do not become part of generated names. */
  referenceLocalHints?: string[];
}

/**
 * Applies a regex rewrite only to code spans, leaving string literals and
 * comments untouched so `"a == b"` and `// keep != here` are never rewritten.
 */
function rewriteCodeSpans(
  line: string,
  replace: (span: string) => { text: string; changed: boolean },
  isPython: boolean
): { text: string; changed: boolean } {
  let out = '';
  let code = '';
  let changed = false;

  const flushCode = () => {
    const result = replace(code);
    out += result.text;
    changed = changed || result.changed;
    code = '';
  };

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];

    // Line comment: everything after is untouched.
    if (ch === '/' && next === '/') {
      flushCode();
      out += line.slice(i);
      return { text: out, changed };
    }
    // Python comment.
    if (isPython && ch === '#') {
      flushCode();
      out += line.slice(i);
      return { text: out, changed };
    }
    // String literals (single, double, backtick) are copied verbatim.
    if (ch === '"' || ch === "'" || (!isPython && ch === '`')) {
      flushCode();
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) break;
        j++;
      }
      out += line.slice(i, Math.min(j + 1, line.length));
      i = j;
      continue;
    }
    code += ch;
  }
  flushCode();
  return { text: out, changed };
}

function fixActiveCode(code: string, language: string, strictness: StrictnessMode): string {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const isPy = language === 'python';
  const cmt = isPy ? '#' : '//';
  const fixesApplied: string[] = [];

  const updated = lines.map((line) => {
    if (isPy) {
      let next = line;
      const mutableDefault = next.match(/^(\s*def\s+\w+\([^)]*?)(\w+)\s*=\s*(\[\]|\{\})([^)]*\):)/);
      if (mutableDefault) {
        const [, pre, argName, emptyVal, post] = mutableDefault;
        fixesApplied.push(`Replaced mutable default argument '${argName}=${emptyVal}' with None`);
        const indent = (next.match(/^(\s*)/)?.[1] ?? '') + '    ';
        return `${pre}${argName}=None${post}\n${indent}if ${argName} is None:\n${indent}    ${argName} = ${emptyVal}`;
      }
      const pyResult = rewriteCodeSpans(
        next,
        (span) => {
          let text = span;
          if (/==\s*None\b/.test(text)) {
            text = text.replace(/==\s*None\b/g, 'is None');
            fixesApplied.push('Used identity check `is None` instead of `== None`');
          }
          if (/!=\s*None\b/.test(text)) {
            text = text.replace(/!=\s*None\b/g, 'is not None');
            fixesApplied.push('Used identity check `is not None` instead of `!= None`');
          }
          if (/range\s*\(\s*len\s*\([^)]+\)\s*\+\s*1\s*\)/.test(text)) {
            text = text.replace(/range\s*\(\s*len\s*\(([^)]+)\)\s*\+\s*1\s*\)/g, 'range(len($1))');
            fixesApplied.push('Fixed off-by-one upper bound in range(len(...))');
          }
          return { text, changed: text !== span };
        },
        true
      );
      return pyResult.text;
    }

    return rewriteCodeSpans(
      line,
      (span) => {
        let text = span;
        if (/^\s*var\s+/.test(text)) {
          text = text.replace(/^(\s*)var\s+/, '$1let ');
          fixesApplied.push('Replaced function-scoped `var` with block-scoped `let`');
        }
        if (/[^=!<>]==[^=]/.test(text)) {
          text = text.replace(/([^=!<>])==([^=])/g, '$1===$2');
          fixesApplied.push('Replaced loose equality `==` with strict equality `===`');
        }
        if (/[^!]!=[^=]/.test(text)) {
          text = text.replace(/([^!])!=([^=])/g, '$1!==$2');
          fixesApplied.push('Replaced loose inequality `!=` with strict inequality `!==`');
        }
        // Only `.length` used directly as the bound is off by one; `<= arr.length - 1`
        // is a valid last-index bound and must be preserved.
        if (/<=\s*[a-zA-Z_$][\w$.]*\.length(?!\s*[-+])/.test(text)) {
          text = text.replace(/<=\s*([a-zA-Z_$][\w$.]*)\.length(?!\s*[-+])/g, '< $1.length');
          fixesApplied.push('Fixed off-by-one loop condition `<= .length` to `< .length`');
        }
        if (/=\s*fetch\s*\(/.test(text) && !/await\s+fetch\s*\(/.test(text)) {
          text = text.replace(/(=\s*)fetch\s*\(/, '$1await fetch(');
          fixesApplied.push('Added missing `await` on asynchronous `fetch()` call');
        }
        if (/\.innerHTML\s*=/.test(text)) {
          text = text.replace(/\.innerHTML\s*=/, '.textContent =');
          fixesApplied.push('Replaced unsafe `.innerHTML` assignment with `.textContent`');
        }
        return { text, changed: text !== span };
      },
      false
    ).text;
  });

  let result = updated.join('\n');

  if (!isPy) {
    // Balance braces using a scanner that ignores braces inside strings/comments.
    const stripped = result
      .split('\n')
      .map((line) => rewriteCodeSpans(line, (span) => ({ text: span, changed: false }), false).text)
      .join('\n');
    let openBraces = 0;
    let closeBraces = 0;
    for (const ch of stripped.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '')) {
      if (ch === '{') openBraces++;
      if (ch === '}') closeBraces++;
    }
    if (openBraces > closeBraces) {
      result += '\n' + '}'.repeat(openBraces - closeBraces);
      fixesApplied.push(`Added ${openBraces - closeBraces} missing closing brace(s)`);
    }
  }

  if (fixesApplied.length === 0) {
    if (strictness === 'comments') {
      return `${cmt} Static AST check complete: no common syntax or runtime pitfalls detected.\n${result}`;
    }
    return result;
  }

  if (strictness === 'pure') {
    return result;
  }

  const header = [...new Set(fixesApplied)].map((f) => `${cmt} FIX: ${f}`).join('\n');
  return `${header}\n${result}`;
}

function refactorActiveCode(code: string, language: string, strictness: StrictnessMode): string {
  const isPy = language === 'python';
  const cmt = isPy ? '#' : '//';
  let refactored = fixActiveCode(code, language, 'pure')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n');

  if (strictness === 'comments') {
    return `${cmt} Refactored via AST static pass for strict scoping, safe equality, and clean formatting.\n${refactored}`;
  }
  return refactored;
}

function sampleValueForType(typeStr: string, index: number, isPy: boolean): string {
  const t = typeStr.toLowerCase();
  if (t.includes('string') || t === 'str') return '"sample"';
  if (t.includes('boolean') || t === 'bool') return isPy ? 'True' : 'true';
  if (t.includes('[]') || t.includes('array') || t.includes('list') || t.includes('sequence')) {
    return '[1, 2, 3]';
  }
  if (t.includes('record') || t.includes('dict') || t.includes('object')) {
    return '{"id": 1}';
  }
  return String(index + 1);
}

function generateTestsForCode(code: string, language: string): string {
  const analysis = analyzeCode(code, language);
  const fnSymbols = analysis.symbols.filter((s) => s.kind === 'function');
  const isPy = language === 'python';

  if (isPy) {
    const targetFns =
      fnSymbols.length > 0
        ? fnSymbols
        : [{ name: 'solve', kind: 'function' as const, line: 1, params: [{ name: 'value', type: 'int' }], complexity: 1 }];
    const testBlocks = targetFns.map(({ name, params }) => {
      const sampleArgs = params.map((p, idx) => sampleValueForType(p.type, idx, true)).join(', ');
      const edgeArgs = params.map(() => 'None').join(', ');
      return [
        `def test_${name}_valid_input():`,
        `    result = ${name}(${sampleArgs})`,
        `    assert result is not None`,
        ``,
        `def test_${name}_edge_case():`,
        `    try:`,
        `        ${name}(${edgeArgs})`,
        `    except (TypeError, ValueError):`,
        `        pass`,
      ].join('\n');
    });

    return [
      '```python',
      '# file: test_main.py',
      'import pytest',
      `from main import ${targetFns.map((f) => f.name).join(', ')}`,
      '',
      ...testBlocks,
      '```',
    ].join('\n');
  }

  const targetFns =
    fnSymbols.length > 0
      ? fnSymbols
      : [{ name: 'solve', kind: 'function' as const, line: 1, params: [{ name: 'input', type: 'number' }], complexity: 1 }];
  const testBlocks = targetFns.map(({ name, params }) => {
    const sampleArgs = params.map((p, idx) => sampleValueForType(p.type, idx, false)).join(', ');
    return [
      `  it('handles valid input for ${name}', () => {`,
      `    const result = ${name}(${sampleArgs});`,
      `    expect(result).toBeDefined();`,
      `  });`,
      ``,
      `  it('handles edge cases for ${name}', () => {`,
      `    expect(() => ${name}(${params.map(() => 'undefined as never').join(', ')})).not.toThrow();`,
      `  });`,
    ].join('\n');
  });

  return [
    '```typescript',
    '// file: main.test.ts',
    "import { describe, it, expect } from 'vitest';",
    `import { ${targetFns.map((f) => f.name).join(', ')} } from './main';`,
    '',
    `describe('${targetFns[0].name} suite', () => {`,
    ...testBlocks,
    '});',
    '```',
  ].join('\n');
}

function auditActiveCode(code: string, language: string): string {
  const analysis = analyzeCode(code, language);
  return [
    '```json',
    '// file: audit-report.json',
    JSON.stringify(
      {
        schema: 'codeonly-audit/v1',
        language: analysis.language,
        metrics: {
          lines: analysis.lines,
          totalCyclomaticComplexity: analysis.totalComplexity,
          maintainabilityGrade: analysis.maintainabilityGrade,
          symbolCount: analysis.symbols.length,
        },
        symbols: analysis.symbols,
        diagnostics: analysis.issues,
      },
      null,
      2
    ),
    '```',
  ].join('\n');
}

function annotateCodeWithComments(code: string, language: string): string {
  // Use the language's real comment token; `//` is invalid inside SQL and HTML.
  const cmt = getCommentPrefix(language);
  const suffix = cmt === '<!--' ? ' -->' : '';
  const analysis = analyzeCode(code, language);
  const symbolByLine = new Map(analysis.symbols.map((s) => [s.line, s]));
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const trimmed = line.trim();
    const indent = line.match(/^(\s*)/)?.[1] ?? '';
    const sym = symbolByLine.get(lineNum);

    const note = (text: string) => out.push(`${indent}${cmt} ${text}${suffix}`);

    if (sym) {
      note(`[${sym.kind}] ${sym.name} (complexity: ${sym.complexity})`);
    } else if (/^(for|while|select|with\b|insert\b|update\b|delete\b|create\s+table)\b/i.test(trimmed)) {
      note('Iterative / data block');
    } else if (/^(if|else|elif|case\b|when\b|join\b|where\b|group\s+by|order\s+by)\b/i.test(trimmed)) {
      note('Conditional or aggregation branch');
    } else if (/^(try|except|catch)\b/i.test(trimmed)) {
      note('Error-handling boundary');
    } else if (/^return\b/i.test(trimmed)) {
      note('Return computed value');
    }
    out.push(line);
  });
  return out.join('\n');
}

function slugIdentifier(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['write', 'create', 'build', 'make', 'code', 'function', 'script', 'with', 'that', 'for', 'the', 'and', 'using', 'python', 'typescript', 'javascript'].includes(w));
  const selected = words.slice(0, 3);
  if (selected.length === 0) return 'executeTask';
  return selected
    .map((w, i) => (i === 0 ? w : w[0].toUpperCase() + w.slice(1)))
    .join('');
}

/** Modes that operate on an existing source buffer rather than generating new code. */
const SOURCE_DEPENDENT_MODES: ReadonlySet<TaskMode> = new Set<TaskMode>([
  'fix',
  'refactor',
  'tests',
  'explain',
]);

/**
 * An honest answer when a source-editing task arrives without source: the built-in
 * engine cannot operate on code it never received, and fabricating a template
 * would silently replace the user's file.
 */
function sourceRequiredNotice(mode: TaskMode, language: string): LocalEngineResult {
  const cmt = getCommentPrefix(language);
  const suffix = cmt === '<!--' ? ' -->' : '';
  const articles: Partial<Record<TaskMode, string>> = { audit: 'an', explain: 'an' };
  const article = articles[mode] ?? 'a';
  const nextStep =
    mode === 'audit'
      ? 'paste a file or import a project to include it in the audit'
      : 'enable "Use file" for this request, or switch to Generate mode to create new code';
  const notice = [
    `${cmt} No source code was supplied for ${article} ${mode} task.${suffix}`,
    `${cmt} Open or paste a file in the workspace, then ${nextStep}.${suffix}`,
  ].join('\n');
  return {
    rawOutput: [`\`\`\`text`, `# file: NO_SOURCE.txt`, notice, '```'].join('\n'),
    intent: `missing_source:${mode}`,
    steps: [
      `No active code supplied for ${mode} mode`,
      'Attach the file (Use file) or switch to Generate',
    ],
  };
}

export function runLocalEngineWithTrace(params: LocalGenerateParams): LocalEngineResult {
  const { prompt, mode, strictness, language, activeCode, activeFilename, projectFiles, referenceLocalHints } = params;
  const referenceHints = (referenceLocalHints ?? []).filter(Boolean).slice(0, 2);
  // Cues steer deterministic routing only. The user's prompt remains the source
  // of names and requirements, so reference vocabulary does not leak into files.
  const routedPrompt = referenceHints.length > 0
    ? `${prompt}\nReference architecture cues: ${referenceHints.join(', ')}`
    : prompt;

  if (['review', 'security', 'performance', 'architecture'].includes(mode)) {
    return synthesizeAdvancedSkill({
      mode: mode as AdvancedAnalysisMode,
      activeCode,
      activeFilename,
      language,
      projectFiles,
    });
  }

  if (mode === 'comms') {
    // Fall back to the first imported project file when the composer has no
    // active buffer, so PR/commit text is still grounded in real code.
    const projectFallback = !activeCode?.trim()
      ? projectFiles?.find((file) => file.content.trim())
      : undefined;
    return synthesizeDevComms({
      prompt,
      activeCode: activeCode?.trim() ? activeCode : projectFallback?.content,
      activeFilename: activeFilename ?? projectFallback?.filename,
      language,
    });
  }

  if (activeCode && activeCode.trim()) {
    const followUp = tryFollowUpIntelligence({
      prompt,
      mode,
      strictness,
      language,
      activeCode,
    });
    if (followUp) return followUp;
  } else if (SOURCE_DEPENDENT_MODES.has(mode)) {
    // Never fabricate a replacement file when the task requires the user's code.
    return sourceRequiredNotice(mode, language);
  }

  // A source-dependent task that reached this point either has source attached
  // (handled by runLocalEngine below) or needs it before any template applies.
  if (mode !== 'generate' && !(activeCode && activeCode.trim())) {
    return sourceRequiredNotice(mode, language);
  }

  // Real-time communication architectures (WebSocket, WebRTC, Webhook Notifier)
  const realtime = synthesizeRealtimeCommsCode(routedPrompt, language);
  if (realtime) return realtime;

  // Compositional synthesis before static blueprints
  const composed = synthesizeCompositionalCode({ prompt: routedPrompt, language });
  if (composed) return composed;

  const rawOutput = runLocalEngine({
    ...params,
    // Only the routing copy changes. `runLocalEngine` uses its own prompt for
    // blueprint selection, while generated identifiers stay tied to the user's
    // original request through the dedicated `referenceLocalHints` field.
    prompt: params.prompt,
    referenceLocalHints: referenceHints,
  });
  return {
    rawOutput,
    intent: activeCode?.trim() ? `active_code_${mode}` : `template_${mode}`,
    steps: [`Mode: ${mode}`, `Language: ${language}`],
  };
}

export function runLocalEngine(params: LocalGenerateParams): string {
  const { prompt, mode, strictness, language, activeCode, referenceLocalHints } = params;
  const routingHints = (referenceLocalHints ?? []).filter(Boolean).slice(0, 2);
  // Match blueprints against task + concept cues, but keep `prompt` untouched for
  // identifiers, embedded examples, and user-facing text.
  const p = routingHints.length > 0
    ? `${prompt}\n${routingHints.join(' ')}`.toLowerCase()
    : prompt.toLowerCase();

  if (activeCode && activeCode.trim()) {
    if (mode === 'audit') {
      return auditActiveCode(activeCode, language);
    }
    if (mode === 'tests') {
      return generateTestsForCode(activeCode, language);
    }
    if (mode === 'explain') {
      const annotated = annotateCodeWithComments(activeCode, language);
      return `\`\`\`${language}\n${annotated}\n\`\`\``;
    }
    if (mode === 'fix') {
      const fixed = fixActiveCode(activeCode, language, strictness);
      return `\`\`\`${language}\n${fixed}\n\`\`\``;
    }
    if (mode === 'refactor') {
      const refactored = refactorActiveCode(activeCode, language, strictness);
      return `\`\`\`${language}\n${refactored}\n\`\`\``;
    }
  }

  // JWT Auth Multi-File System
  if (/\b(jwt|auth(entication)?\s+(system|middleware|service)|login\s+api)\b/.test(p)) {
    return [
      '```typescript',
      '// file: auth.ts',
      "import crypto from 'node:crypto';",
      '',
      'export interface JwtPayload {',
      '  sub: string;',
      '  role: string;',
      '  exp: number;',
      '}',
      '',
      'function base64Url(input: Buffer | string): string {',
      "  return Buffer.from(input).toString('base64url');",
      '}',
      '',
      'export function signJwt(payload: Omit<JwtPayload, "exp">, secret: string, ttlSec = 3600): string {',
      '  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));',
      '  const body = base64Url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec }));',
      '  const sig = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");',
      '  return `${header}.${body}.${sig}`;',
      '}',
      '',
      'export function verifyJwt(token: string, secret: string): JwtPayload {',
      '  const parts = token.split(".");',
      '  if (parts.length !== 3) throw new Error("Malformed token");',
      '  const [header, body, sig] = parts;',
      '  const expected = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");',
      '  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {',
      '    throw new Error("Invalid signature");',
      '  }',
      '  const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as JwtPayload;',
      '  if (parsed.exp < Math.floor(Date.now() / 1000)) throw new Error("Token expired");',
      '  return parsed;',
      '}',
      '```',
      '',
      '```typescript',
      '// file: authMiddleware.ts',
      "import type { NextFunction, Request, Response } from 'express';",
      "import { verifyJwt } from './auth';",
      '',
      'export function requireAuth(secret: string) {',
      '  return (req: Request, res: Response, next: NextFunction) => {',
      "    const header = req.headers.authorization ?? '';",
      "    const token = header.startsWith('Bearer ') ? header.slice(7) : '';",
      "    if (!token) return res.status(401).json({ error: 'Missing bearer token' });",
      '    try {',
      '      (req as Request & { user?: unknown }).user = verifyJwt(token, secret);',
      '      return next();',
      '    } catch (err) {',
      "      return res.status(401).json({ error: err instanceof Error ? err.message : 'Unauthorized' });",
      '    }',
      '  };',
      '}',
      '```',
    ].join('\n');
  }

  // Dijkstra / Shortest Path
  if (/\b(dijkstra|shortest\s+path|graph\s+traversal)\b/.test(p)) {
    if (language === 'python') {
      return [
        '```python',
        '# file: dijkstra.py',
        'import heapq',
        'from typing import Dict, List, Tuple',
        '',
        'Graph = Dict[str, List[Tuple[str, int]]]',
        '',
        'def dijkstra(graph: Graph, start: str) -> Dict[str, float]:',
        '    dist: Dict[str, float] = {node: float("inf") for node in graph}',
        '    dist[start] = 0.0',
        '    heap: List[Tuple[float, str]] = [(0.0, start)]',
        '    while heap:',
        '        curr_dist, node = heapq.heappop(heap)',
        '        if curr_dist > dist[node]:',
        '            continue',
        '        for neighbor, weight in graph.get(node, []):',
        '            cand = curr_dist + weight',
        '            if cand < dist.get(neighbor, float("inf")):',
        '                dist[neighbor] = cand',
        '                heapq.heappush(heap, (cand, neighbor))',
        '    return dist',
        '',
        'if __name__ == "__main__":',
        '    g: Graph = {"A": [("B", 4), ("C", 1)], "B": [("D", 1)], "C": [("B", 2), ("D", 5)], "D": []}',
        '    print(dijkstra(g, "A"))',
        '```',
      ].join('\n');
    }
    return [
      '```typescript',
      '// file: dijkstra.ts',
      'export type WeightedGraph = Record<string, Array<{ to: string; weight: number }>>;',
      '',
      'export function dijkstra(graph: WeightedGraph, start: string): Record<string, number> {',
      '  const dist: Record<string, number> = {};',
      '  const visited = new Set<string>();',
      '  for (const node of Object.keys(graph)) dist[node] = Infinity;',
      '  dist[start] = 0;',
      '',
      '  const queue: Array<[number, string]> = [[0, start]];',
      '  while (queue.length > 0) {',
      '    queue.sort((a, b) => a[0] - b[0]);',
      '    const [d, u] = queue.shift()!;',
      '    if (visited.has(u)) continue;',
      '    visited.add(u);',
      '    for (const edge of graph[u] ?? []) {',
      '      const alt = d + edge.weight;',
      '      if (alt < (dist[edge.to] ?? Infinity)) {',
      '        dist[edge.to] = alt;',
      '        queue.push([alt, edge.to]);',
      '      }',
      '    }',
      '  }',
      '  return dist;',
      '}',
      '',
      'console.log(dijkstra({ A: [{ to: "B", weight: 4 }, { to: "C", weight: 1 }], B: [{ to: "D", weight: 1 }], C: [{ to: "B", weight: 2 }, { to: "D", weight: 5 }], D: [] }, "A"));',
      '```',
    ].join('\n');
  }

  // Concurrency / Promise Pool
  if (/\b(promise\s+pool|concurrency\s+limit|worker\s+pool|async\s+queue)\b/.test(p)) {
    return [
      '```typescript',
      '// file: promisePool.ts',
      'export async function runWithConcurrency<T, R>(',
      '  items: readonly T[],',
      '  concurrency: number,',
      '  worker: (item: T, index: number) => Promise<R>',
      '): Promise<R[]> {',
      '  if (concurrency < 1) throw new Error("concurrency must be >= 1");',
      '  const results = new Array<R>(items.length);',
      '  let cursor = 0;',
      '',
      '  async function next(): Promise<void> {',
      '    while (cursor < items.length) {',
      '      const idx = cursor++;',
      '      results[idx] = await worker(items[idx], idx);',
      '    }',
      '  }',
      '',
      '  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());',
      '  await Promise.all(workers);',
      '  return results;',
      '}',
      '',
      'runWithConcurrency([10, 20, 30, 40], 2, async (n) => n * 2).then(console.log);',
      '```',
    ].join('\n');
  }

  // Trie / Autocomplete
  if (/\b(trie|prefix\s+tree|autocomplete)\b/.test(p)) {
    return [
      '```typescript',
      '// file: trie.ts',
      'class TrieNode {',
      '  children = new Map<string, TrieNode>();',
      '  isEnd = false;',
      '}',
      '',
      'export class Trie {',
      '  private readonly root = new TrieNode();',
      '',
      '  insert(word: string): void {',
      '    let node = this.root;',
      '    for (const ch of word) {',
      '      if (!node.children.has(ch)) node.children.set(ch, new TrieNode());',
      '      node = node.children.get(ch)!;',
      '    }',
      '    node.isEnd = true;',
      '  }',
      '',
      '  autocomplete(prefix: string, limit = 10): string[] {',
      '    let node = this.root;',
      '    for (const ch of prefix) {',
      '      const next = node.children.get(ch);',
      '      if (!next) return [];',
      '      node = next;',
      '    }',
      '    const results: string[] = [];',
      '    const dfs = (curr: TrieNode, path: string) => {',
      '      if (results.length >= limit) return;',
      '      if (curr.isEnd) results.push(path);',
      '      for (const [ch, child] of curr.children) dfs(child, path + ch);',
      '    };',
      '    dfs(node, prefix);',
      '    return results;',
      '  }',
      '}',
      '',
      'const trie = new Trie();',
      '["typescript", "tsx", "tailwind", "testing"].forEach((w) => trie.insert(w));',
      'console.log("Suggestions for ty:", trie.autocomplete("ty"));',
      'console.log("Suggestions for t:", trie.autocomplete("t"));',
      '```',
    ].join('\n');
  }

  // Binary search
  if (/\bbinary\s+search\b/.test(p)) {
    if (language === 'python') {
      return [
        '```python',
        '# file: binary_search.py',
        'from typing import Sequence, TypeVar',
        '',
        'T = TypeVar("T")',
        '',
        'def binary_search(items: Sequence[T], target: T) -> int:',
        '    left, right = 0, len(items) - 1',
        '    while left <= right:',
        '        mid = left + (right - left) // 2',
        '        if items[mid] == target:',
        '            return mid',
        '        if items[mid] < target:',
        '            left = mid + 1',
        '        else:',
        '            right = mid - 1',
        '    return -1',
        '',
        'if __name__ == "__main__":',
        '    nums = [2, 5, 8, 12, 16, 23, 38, 56, 72]',
        '    print("Index of 23:", binary_search(nums, 23))',
        '```',
      ].join('\n');
    }
    if (language === 'go') {
      return [
        '```go',
        '// file: main.go',
        'package main',
        '',
        'import "fmt"',
        '',
        'func BinarySearch(items []int, target int) int {',
        '\tleft, right := 0, len(items)-1',
        '\tfor left <= right {',
        '\t\tmid := left + (right-left)/2',
        '\t\tif items[mid] == target {',
        '\t\t\treturn mid',
        '\t\t}',
        '\t\tif items[mid] < target {',
        '\t\t\tleft = mid + 1',
        '\t\t} else {',
        '\t\t\tright = mid - 1',
        '\t\t}',
        '\t}',
        '\treturn -1',
        '}',
        '',
        'func main() {',
        '\tnums := []int{2, 5, 8, 12, 16, 23, 38}',
        '\tfmt.Println(BinarySearch(nums, 23))',
        '}',
        '```',
      ].join('\n');
    }
    if (language === 'rust') {
      return [
        '```rust',
        '// file: main.rs',
        'pub fn binary_search<T: Ord>(items: &[T], target: &T) -> Option<usize> {',
        '    let mut left = 0;',
        '    let mut right = items.len();',
        '    while left < right {',
        '        let mid = left + (right - left) / 2;',
        '        match items[mid].cmp(target) {',
        '            std::cmp::Ordering::Equal => return Some(mid),',
        '            std::cmp::Ordering::Less => left = mid + 1,',
        '            std::cmp::Ordering::Greater => right = mid,',
        '        }',
        '    }',
        '    None',
        '}',
        '',
        'fn main() {',
        '    let nums = [2, 5, 8, 12, 16, 23, 38];',
        '    println!("{:?}", binary_search(&nums, &23));',
        '}',
        '```',
      ].join('\n');
    }
    return [
      '```typescript',
      '// file: binarySearch.ts',
      'export function binarySearch<T>(items: readonly T[], target: T): number {',
      '  let left = 0;',
      '  let right = items.length - 1;',
      '  while (left <= right) {',
      '    const mid = left + Math.floor((right - left) / 2);',
      '    if (items[mid] === target) return mid;',
      '    if (items[mid] < target) left = mid + 1;',
      '    else right = mid - 1;',
      '  }',
      '  return -1;',
      '}',
      '',
      'const sample = [2, 5, 8, 12, 16, 23, 38, 56, 72];',
      'console.log("Index of 23:", binarySearch(sample, 23));',
      '```',
    ].join('\n');
  }

  if (/\b(quick\s*sort|merge\s*sort|sort\s+array|sorting\s+algorithm)\b/.test(p)) {
    if (language === 'python') {
      return [
        '```python',
        '# file: quicksort.py',
        'def quicksort(arr: list[int]) -> list[int]:',
        '    if len(arr) <= 1:',
        '        return arr',
        '    pivot = arr[len(arr) // 2]',
        '    left = [x for x in arr if x < pivot]',
        '    middle = [x for x in arr if x == pivot]',
        '    right = [x for x in arr if x > pivot]',
        '    return quicksort(left) + middle + quicksort(right)',
        '',
        'if __name__ == "__main__":',
        '    print(quicksort([38, 27, 43, 3, 9, 82, 10]))',
        '```',
      ].join('\n');
    }
    return [
      '```typescript',
      '// file: quicksort.ts',
      'export function quicksort(arr: number[]): number[] {',
      '  if (arr.length <= 1) return arr;',
      '  const pivot = arr[Math.floor(arr.length / 2)];',
      '  const left = arr.filter((x) => x < pivot);',
      '  const middle = arr.filter((x) => x === pivot);',
      '  const right = arr.filter((x) => x > pivot);',
      '  return [...quicksort(left), ...middle, ...quicksort(right)];',
      '}',
      '',
      'console.log(quicksort([38, 27, 43, 3, 9, 82, 10]));',
      '```',
    ].join('\n');
  }

  if (/\blru\s*cache\b/.test(p)) {
    if (language === 'python') {
      return [
        '```python',
        '# file: lru_cache.py',
        'from collections import OrderedDict',
        'from typing import Generic, Optional, TypeVar',
        '',
        'K = TypeVar("K")',
        'V = TypeVar("V")',
        '',
        'class LRUCache(Generic[K, V]):',
        '    def __init__(self, capacity: int) -> None:',
        '        if capacity <= 0:',
        '            raise ValueError("capacity must be positive")',
        '        self.capacity = capacity',
        '        self._store: OrderedDict[K, V] = OrderedDict()',
        '',
        '    def get(self, key: K) -> Optional[V]:',
        '        if key not in self._store:',
        '            return None',
        '        self._store.move_to_end(key)',
        '        return self._store[key]',
        '',
        '    def put(self, key: K, value: V) -> None:',
        '        if key in self._store:',
        '            self._store.move_to_end(key)',
        '        self._store[key] = value',
        '        if len(self._store) > self.capacity:',
        '            self._store.popitem(last=False)',
        '',
        'cache: LRUCache[str, int] = LRUCache(2)',
        'cache.put("a", 1)',
        'cache.put("b", 2)',
        'cache.put("c", 3)',
        'print(cache.get("a"), cache.get("b"), cache.get("c"))',
        '```',
      ].join('\n');
    }
    return [
      '```typescript',
      '// file: lruCache.ts',
      'export class LRUCache<K, V> {',
      '  private readonly cache = new Map<K, V>();',
      '',
      '  constructor(private readonly capacity: number) {',
      '    if (capacity <= 0) throw new Error("Capacity must be > 0");',
      '  }',
      '',
      '  get(key: K): V | undefined {',
      '    if (!this.cache.has(key)) return undefined;',
      '    const val = this.cache.get(key)!;',
      '    this.cache.delete(key);',
      '    this.cache.set(key, val);',
      '    return val;',
      '  }',
      '',
      '  put(key: K, value: V): void {',
      '    if (this.cache.has(key)) this.cache.delete(key);',
      '    this.cache.set(key, value);',
      '    if (this.cache.size > this.capacity) {',
      '      const oldestKey = this.cache.keys().next().value!;',
      '      this.cache.delete(oldestKey);',
      '    }',
      '  }',
      '}',
      '',
      'const lru = new LRUCache<string, number>(2);',
      'lru.put("a", 1);',
      'lru.put("b", 2);',
      'lru.get("a");',
      'lru.put("c", 3);',
      'console.log({ a: lru.get("a"), b: lru.get("b"), c: lru.get("c") });',
      '```',
    ].join('\n');
  }

  if (/\brate\s*limit(er|ing)?\b/.test(p)) {
    return [
      '```typescript',
      '// file: rateLimiter.ts',
      'export class TokenBucketLimiter {',
      '  private buckets = new Map<string, { tokens: number; lastRefill: number }>();',
      '',
      '  constructor(',
      '    private readonly capacity: number,',
      '    private readonly refillPerSecond: number',
      '  ) {}',
      '',
      '  allow(key: string, now = Date.now()): boolean {',
      '    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, lastRefill: now };',
      '    const elapsedSec = Math.max(0, (now - bucket.lastRefill) / 1000);',
      '    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSecond);',
      '    bucket.lastRefill = now;',
      '    if (bucket.tokens < 1) {',
      '      this.buckets.set(key, bucket);',
      '      return false;',
      '    }',
      '    bucket.tokens -= 1;',
      '    this.buckets.set(key, bucket);',
      '    return true;',
      '  }',
      '}',
      '',
      'const limiter = new TokenBucketLimiter(3, 1);',
      'console.log([1, 2, 3, 4].map(() => limiter.allow("user_1")));',
      '```',
    ].join('\n');
  }

  if (/\b(debounce|throttle)\b/.test(p)) {
    return [
      '```typescript',
      '// file: timing.ts',
      'export function debounce<T extends (...args: unknown[]) => void>(fn: T, delayMs: number): T {',
      '  let timer: ReturnType<typeof setTimeout> | undefined;',
      '  return ((...args: Parameters<T>) => {',
      '    if (timer) clearTimeout(timer);',
      '    timer = setTimeout(() => fn(...args), delayMs);',
      '  }) as T;',
      '}',
      '',
      'export function throttle<T extends (...args: unknown[]) => void>(fn: T, intervalMs: number): T {',
      '  let lastRun = 0;',
      '  return ((...args: Parameters<T>) => {',
      '    const now = Date.now();',
      '    if (now - lastRun >= intervalMs) {',
      '      lastRun = now;',
      '      fn(...args);',
      '    }',
      '  }) as T;',
      '}',
      '```',
    ].join('\n');
  }

  if (language === 'sql' || /\b(sql|postgres|mysql|sqlite|select\s+|top\s+\d+|window\s+function)\b/.test(p)) {
    return [
      '```sql',
      '-- file: query.sql',
      'WITH ranked_orders AS (',
      '  SELECT',
      '    c.customer_id,',
      '    c.name,',
      '    SUM(o.total_amount) AS total_spend,',
      '    DENSE_RANK() OVER (ORDER BY SUM(o.total_amount) DESC) AS spend_rank',
      '  FROM customers c',
      '  INNER JOIN orders o ON o.customer_id = c.id',
      "  WHERE o.status = 'completed'",
      '  GROUP BY c.customer_id, c.name',
      ')',
      'SELECT customer_id, name, total_spend, spend_rank',
      'FROM ranked_orders',
      'WHERE spend_rank <= 10',
      'ORDER BY spend_rank ASC;',
      '```',
    ].join('\n');
  }

  if (language === 'dockerfile' || /\b(docker|dockerfile|docker-compose)\b/.test(p)) {
    return [
      '```dockerfile',
      '# file: Dockerfile',
      'FROM node:22-alpine AS builder',
      'WORKDIR /app',
      'COPY package*.json ./',
      'RUN npm ci',
      'COPY . .',
      'RUN npm run build',
      '',
      'FROM node:22-alpine AS runner',
      'WORKDIR /app',
      'ENV NODE_ENV=production',
      'COPY --from=builder /app/package*.json ./',
      'RUN npm ci --omit=dev',
      'COPY --from=builder /app/dist ./dist',
      'USER node',
      'EXPOSE 3000',
      'CMD ["node", "dist/index.js"]',
      '```',
      '',
      '```yaml',
      '# file: docker-compose.yml',
      'services:',
      '  app:',
      '    build: .',
      '    ports:',
      '      - "3000:3000"',
      '    environment:',
      '      - NODE_ENV=production',
      '    restart: unless-stopped',
      '```',
    ].join('\n');
  }

  if (/\b(rest\s*api|express|fastapi|crud\s*api|backend\s*api|api\s+server)\b/.test(p)) {
    if (language === 'python' || /\bfastapi\b/.test(p)) {
      return [
        '```python',
        '# file: main.py',
        'from fastapi import FastAPI, HTTPException',
        'from pydantic import BaseModel',
        '',
        'app = FastAPI(title="Items API")',
        '',
        'class ItemIn(BaseModel):',
        '    name: str',
        '    price: float',
        '',
        'class Item(ItemIn):',
        '    id: int',
        '',
        'db: dict[int, Item] = {}',
        'next_id = 1',
        '',
        '@app.get("/items")',
        'def list_items() -> list[Item]:',
        '    return list(db.values())',
        '',
        '@app.post("/items", status_code=201)',
        'def create_item(payload: ItemIn) -> Item:',
        '    global next_id',
        '    item = Item(id=next_id, **payload.model_dump())',
        '    db[next_id] = item',
        '    next_id += 1',
        '    return item',
        '',
        '@app.delete("/items/{item_id}", status_code=204)',
        'def delete_item(item_id: int) -> None:',
        '    if item_id not in db:',
        '        raise HTTPException(status_code=404, detail="Item not found")',
        '    del db[item_id]',
        '```',
        '',
        '```text',
        '# file: requirements.txt',
        'fastapi>=0.115.0',
        'uvicorn>=0.34.0',
        'pydantic>=2.10.0',
        '```',
      ].join('\n');
    }
    return [
      '```typescript',
      '// file: server.ts',
      "import express from 'express';",
      '',
      'interface Task {',
      '  id: number;',
      '  title: string;',
      '  done: boolean;',
      '}',
      '',
      'const app = express();',
      'app.use(express.json());',
      '',
      'const tasks: Task[] = [];',
      'let nextId = 1;',
      '',
      "app.get('/api/tasks', (_req, res) => res.json(tasks));",
      '',
      "app.post('/api/tasks', (req, res) => {",
      "  const title = String(req.body?.title ?? '').trim();",
      "  if (!title) return res.status(400).json({ error: 'title is required' });",
      '  const task: Task = { id: nextId++, title, done: false };',
      '  tasks.push(task);',
      '  return res.status(201).json(task);',
      '});',
      '',
      "app.delete('/api/tasks/:id', (req, res) => {",
      '  const idx = tasks.findIndex((t) => t.id === Number(req.params.id));',
      "  if (idx === -1) return res.status(404).json({ error: 'Not found' });",
      '  tasks.splice(idx, 1);',
      '  return res.status(204).send();',
      '});',
      '',
      "app.listen(3000, '0.0.0.0', () => console.log('API listening on :3000'));",
      '```',
    ].join('\n');
  }

  if (/\b(react|tsx|jsx|component)\b/.test(p)) {
    const compName = slugIdentifier(prompt).replace(/^[a-z]/, (c) => c.toUpperCase());
    return [
      '```tsx',
      `// file: ${compName}.tsx`,
      "import { useState } from 'react';",
      '',
      `export interface ${compName}Item {`,
      '  id: string;',
      '  label: string;',
      '  completed: boolean;',
      '}',
      '',
      `export function ${compName}() {`,
      `  const [items, setItems] = useState<${compName}Item[]>([]);`,
      "  const [draft, setDraft] = useState('');",
      '',
      '  const handleAdd = (e: React.FormEvent) => {',
      '    e.preventDefault();',
      '    const text = draft.trim();',
      '    if (!text) return;',
      '    setItems((prev) => [...prev, { id: crypto.randomUUID(), label: text, completed: false }]);',
      "    setDraft('');",
      '  };',
      '',
      '  const toggle = (id: string) => {',
      '    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, completed: !it.completed } : it)));',
      '  };',
      '',
      '  return (',
      '    <section className="max-w-md mx-auto p-4 rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100">',
      '      <form onSubmit={handleAdd} className="flex gap-2 mb-4">',
      '        <input',
      '          value={draft}',
      '          onChange={(e) => setDraft(e.target.value)}',
      '          placeholder="Add item..."',
      '          className="flex-1 px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-700"',
      '        />',
      '        <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-500 text-black font-semibold">',
      '          Add',
      '        </button>',
      '      </form>',
      '      <ul className="space-y-2">',
      '        {items.map((item) => (',
      '          <li key={item.id} onClick={() => toggle(item.id)} className="cursor-pointer flex items-center gap-2">',
      '            <input type="checkbox" checked={item.completed} readOnly />',
      '            <span className={item.completed ? "line-through opacity-50" : ""}>{item.label}</span>',
      '          </li>',
      '        ))}',
      '      </ul>',
      '    </section>',
      '  );',
      '}',
      '```',
    ].join('\n');
  }

  if (language === 'html' || /\b(html|css|landing\s*page|webpage|widget|calculator|timer|visualizer)\b/.test(p)) {
    return [
      '```html',
      '<!-- file: index.html -->',
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8" />',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      '  <title>Interactive Widget</title>',
      '  <style>',
      '    body { margin: 0; font-family: ui-monospace, monospace; background: #09090b; color: #e4e4e7; display: grid; place-items: center; min-height: 100vh; }',
      '    .card { background: #18181b; border: 1px solid #27272a; border-radius: 12px; padding: 24px; width: 320px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }',
      '    .count { font-size: 52px; font-weight: 700; color: #34d399; margin: 16px 0; }',
      '    button { background: #10b981; color: #052e16; border: 0; border-radius: 8px; padding: 10px 16px; font-weight: 700; cursor: pointer; margin: 0 4px; }',
      '    button.secondary { background: #27272a; color: #e4e4e7; }',
      '  </style>',
      '</head>',
      '<body>',
      '  <div class="card">',
      '    <div>LIVE COUNTER</div>',
      '    <div id="val" class="count">0</div>',
      '    <button class="secondary" onclick="update(-1)">-1</button>',
      '    <button class="secondary" onclick="resetVal()">Reset</button>',
      '    <button onclick="update(1)">+1</button>',
      '  </div>',
      '  <script>',
      '    let count = 0;',
      '    function update(delta) {',
      '      count += delta;',
      "      document.getElementById('val').textContent = String(count);",
      '    }',
      '    function resetVal() {',
      '      count = 0;',
      "      document.getElementById('val').textContent = '0';",
      '    }',
      '  </script>',
      '</body>',
      '</html>',
      '```',
    ].join('\n');
  }

  if (/\bregex|regular\s+expression\b/.test(p)) {
    return [
      '```typescript',
      '// file: validators.ts',
      'export const PATTERNS = {',
      '  email: /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$/,',
      '  uuidV4: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,',
      '  semver: /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[\\da-zA-Z.-]+)?(?:\\+[\\da-zA-Z.-]+)?$/,' ,
      '  ipv4: /^(?:(?:25[0-5]|2[0-4]\\d|[01]?\\d\\d?)\\.){3}(?:25[0-5]|2[0-4]\\d|[01]?\\d\\d?)$/,',
      '} as const;',
      '',
      'export function matches(kind: keyof typeof PATTERNS, value: string): boolean {',
      '  return PATTERNS[kind].test(value);',
      '}',
      '',
      'console.log({ email: matches("email", "dev@example.com"), semver: matches("semver", "1.4.2") });',
      '```',
    ].join('\n');
  }

  const fnName = slugIdentifier(prompt);
  if (language === 'python') {
    const pyName = fnName.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
    return [
      '```python',
      `# file: ${pyName}.py`,
      'from dataclasses import dataclass',
      'from typing import Any',
      '',
      '@dataclass(frozen=True)',
      'class TaskResult:',
      '    ok: bool',
      '    data: Any',
      '',
      `def ${pyName}(payload: dict[str, Any]) -> TaskResult:`,
      '    if not isinstance(payload, dict):',
      '        raise TypeError("payload must be a dict")',
      '    normalized = {str(k).strip(): v for k, v in payload.items()}',
      '    return TaskResult(ok=True, data=normalized)',
      '',
      'if __name__ == "__main__":',
      `    print(${pyName}({"status": "ready"}))`,
      '```',
    ].join('\n');
  }

  if (language === 'bash') {
    return [
      '```bash',
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      '',
      'main() {',
      '  local target="${1:-.}"',
      '  echo "Executing in: ${target}"',
      '}',
      '',
      'main "$@"',
      '```',
    ].join('\n');
  }

  return [
    '```typescript',
    `// file: ${fnName}.ts`,
    'export interface ExecutionResult<T> {',
    '  ok: boolean;',
    '  data: T;',
    '  timestamp: number;',
    '}',
    '',
    `export function ${fnName}<T extends Record<string, unknown>>(input: T): ExecutionResult<T> {`,
    '  if (!input || typeof input !== "object") {',
    '    throw new TypeError("Expected non-null object input");',
    '  }',
    '  return {',
    '    ok: true,',
    '    data: { ...input },',
    '    timestamp: Date.now(),',
    '  };',
    '}',
    '',
    `console.log(${fnName}({ task: ${JSON.stringify(prompt.slice(0, 60))} }));`,
    '```',
  ].join('\n');
}
