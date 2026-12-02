import { describe, expect, it } from 'vitest';
import {
  estimateTokens,
  extractImports,
  renderContext,
  resolveImport,
  selectContext,
} from '../src/core/context.js';
import {
  buildRepairPrompt,
  extractCodeBlock,
  repairGeneratedCode,
} from '../src/core/repair.js';
import { parseRetryAfter } from '../src/core/providers.js';
import { runCodeOnlyAI } from '../src/core/index.js';

describe('adaptive context selection', () => {
  const workspace = [
    {
      filename: 'server/routes/user.ts',
      language: 'typescript',
      content: "import { signJWT } from '../auth/jwt';\nexport function getUser(id: string) { return { id, token: signJWT({ id }) }; }",
    },
    {
      filename: 'server/auth/jwt.ts',
      language: 'typescript',
      content: "export function signJWT(payload: object) { return 't' + JSON.stringify(payload); }",
    },
    {
      filename: 'server/auth/session.ts',
      language: 'typescript',
      content: 'export const sessions = new Map();',
    },
    { filename: 'client/App.tsx', language: 'tsx', content: 'export function App() { return null; }' },
    { filename: 'docs/readme.md', language: 'markdown', content: '# docs' },
    {
      filename: 'shared/types.ts',
      language: 'typescript',
      content: 'export interface User { id: string; token: string; }',
    },
  ];

  it('extracts import specifiers in all common forms', () => {
    const imports = extractImports(
      "import a from './a';\nimport './side';\nconst b = require('./b');\nimport { c } from '../c';"
    );
    expect(imports).toEqual(expect.arrayContaining(['./a', './side', './b', '../c']));
  });

  it('resolves relative imports including index files', () => {
    const files = [
      { filename: 'src/auth/jwt.ts' },
      { filename: 'src/utils/index.ts' },
    ];
    expect(resolveImport('../auth/jwt', 'src/routes/user.ts', files)).toBe('src/auth/jwt.ts');
    expect(resolveImport('../utils', 'src/routes/user.ts', files)).toBe('src/utils/index.ts');
    expect(resolveImport('react', 'src/routes/user.ts', files)).toBeUndefined();
  });

  it('picks the file the active file imports, and drops unrelated ones', () => {
    const selection = selectContext({
      prompt: 'Add refresh token support to getUser',
      activeFilename: 'server/routes/user.ts',
      activeCode: workspace[0].content,
      projectFiles: workspace,
    });
    const names = selection.files.map((file) => file.filename);
    expect(names).toContain('server/auth/jwt.ts');
    expect(names).not.toContain('docs/readme.md');
    expect(names).not.toContain('client/App.tsx');
    expect(selection.files[0].reason).toMatch(/imported by the active file/);
  });

  it('includes shared types when the prompt names the type', () => {
    const selection = selectContext({
      prompt: 'Add a User validation helper',
      activeFilename: 'server/routes/user.ts',
      activeCode: workspace[0].content,
      projectFiles: workspace,
    });
    expect(selection.files.map((file) => file.filename)).toContain('shared/types.ts');
  });

  it('respects the token budget and marks truncation', () => {
    const big = {
      filename: 'server/auth/jwt.ts',
      language: 'typescript',
      content: `import { signJWT } from './jwt';\n${'// filler\n'.repeat(4000)}`,
    };
    const selection = selectContext({
      prompt: 'refactor jwt',
      activeFilename: 'server/routes/user.ts',
      activeCode: workspace[0].content,
      projectFiles: [big],
      budget: 300,
    });
    expect(selection.estimatedTokens).toBeLessThanOrEqual(400);
    if (selection.files.length > 0) {
      expect(selection.files[0].truncated).toBe(true);
      expect(selection.files[0].content).toMatch(/truncated to fit/);
    }
  });

  it('returns nothing when no file is relevant', () => {
    const selection = selectContext({
      prompt: 'write a sort function',
      activeFilename: undefined,
      projectFiles: [workspace[4]],
    });
    expect(selection.files).toHaveLength(0);
    expect(selection.strategy).toBe('nothing-relevant');
  });

  it('renders selected files with filename headers', () => {
    const selection = selectContext({
      prompt: 'fix getUser',
      activeFilename: 'server/routes/user.ts',
      activeCode: workspace[0].content,
      projectFiles: workspace,
    });
    const rendered = renderContext(selection);
    expect(rendered).toContain('// file: server/auth/jwt.ts');
  });

  it('estimates tokens without exploding on large input', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('a'.repeat(4000))).toBe(1000);
  });
});

describe('agentic repair loop', () => {
  const brokenOriginal = `export function total(items: number[]) {
  return items.reduce((a, b) => a + b, 0);
`;

  it('asks the model to fix diagnostics the healer cannot handle', async () => {
    const fixed = `export function total(items: number[]) {
  return items.reduce((a, b) => a + b, 0);
}`;
    const calls: string[] = [];
    const result = await repairGeneratedCode(
      [{ filename: 'sum.ts', language: 'typescript', content: brokenOriginal }],
      {
        mode: 'generate',
        originalPrompt: 'Sum numbers',
        language: 'typescript',
        projectFiles: [],
        maxRounds: 2,
        callModel: async (prompt) => {
          calls.push(prompt);
          return { rawOutput: '```typescript\n' + fixed + '\n```', modelUsed: 'model' };
        },
      }
    );

    expect(calls).toHaveLength(1);
    // The repair prompt must carry the actual diagnostics, not a vague request.
    expect(calls[0]).toMatch(/syntax-error|Problems found/);
    expect(calls[0]).toContain('sum.ts');
    expect(result.rounds[0].accepted).toBe(true);
    expect(result.rounds[0].issuesAfter).toBeLessThan(result.rounds[0].issuesBefore);
    expect(result.converged).toBe(true);
  });

  it('rejects a rewrite that makes things worse and keeps the original', async () => {
    const worse = 'var q = 1; if (q == 2) {} function bad( { }';
    let calls = 0;
    const result = await repairGeneratedCode(
      [{ filename: 'sum.ts', language: 'typescript', content: brokenOriginal }],
      {
        mode: 'generate',
        originalPrompt: 'Sum numbers',
        language: 'typescript',
        projectFiles: [],
        maxRounds: 3,
        callModel: async () => {
          calls++;
          return { rawOutput: worse, modelUsed: 'bad' };
        },
      }
    );

    expect(result.rounds.filter((round) => round.accepted)).toHaveLength(0);
    expect(result.files[0].content).toContain('reduce');
    // Stop after one bad rewrite rather than thrashing.
    expect(calls).toBe(1);
    expect(result.converged).toBe(false);
  });

  it('survives a provider that throws', async () => {
    const result = await repairGeneratedCode(
      [{ filename: 'b.ts', language: 'typescript', content: brokenOriginal }],
      {
        mode: 'generate',
        originalPrompt: 'x',
        language: 'typescript',
        projectFiles: [],
        maxRounds: 2,
        callModel: async () => {
          throw new Error('provider exploded');
        },
      }
    );
    expect(result.repairCalls).toBe(0);
    expect(result.files[0].content.length).toBeGreaterThan(0);
    expect(result.steps.join(' ')).toMatch(/model call failed/);
  });

  it('never spends a model call when the healer already fixed everything', async () => {
    let calls = 0;
    const result = await repairGeneratedCode(
      [{ filename: 'c.ts', language: 'typescript', content: 'var x = 1;\nif (x == 2) { run(); }' }],
      {
        mode: 'generate',
        originalPrompt: 'x',
        language: 'typescript',
        projectFiles: [],
        maxRounds: 2,
        callModel: async () => {
          calls++;
          return { rawOutput: '', modelUsed: '' };
        },
      }
    );
    expect(calls).toBe(0);
    expect(result.files[0].content).toContain('let x');
  });

  it('makes no model calls when disabled or maxRounds is 0', async () => {
    let calls = 0;
    const callModel = async () => {
      calls++;
      return { rawOutput: '', modelUsed: '' };
    };
    await repairGeneratedCode([{ filename: 'd.ts', language: 'typescript', content: brokenOriginal }], {
      mode: 'generate',
      originalPrompt: 'x',
      language: 'typescript',
      projectFiles: [],
      maxRounds: 0,
      callModel,
    });
    await repairGeneratedCode([{ filename: 'd.ts', language: 'typescript', content: brokenOriginal }], {
      mode: 'generate',
      originalPrompt: 'x',
      language: 'typescript',
      projectFiles: [],
      enabled: false,
      callModel,
    });
    expect(calls).toBe(0);
  });

  it('builds a repair prompt naming the file, lines, and rules', () => {
    const prompt = buildRepairPrompt({
      filename: 'a.ts',
      language: 'typescript',
      code: 'var x = 1',
      issues: [
        { id: 'x1', line: 3, rule: 'eqeqeq', message: 'Use === instead of ==', severity: 'warning', fixable: true },
      ],
      verification: { status: 'failed', blocking: true, checks: [{ name: 'parse:a.ts', status: 'failed', detail: 'Syntax error at line 3' }] },
      mode: 'generate',
      attempt: 1,
      originalPrompt: 'write a comparison',
    });
    expect(prompt).toContain('a.ts (typescript)');
    expect(prompt).toContain('line 3');
    expect(prompt).toContain('eqeqeq');
    expect(prompt).toContain('parse:a.ts');
    expect(prompt).toContain('write a comparison');
    // It must instruct the model to return code only.
    expect(prompt).toMatch(/Return only the corrected code/);
  });

  it('extracts fenced code and tolerates missing fences', () => {
    expect(extractCodeBlock('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
    expect(extractCodeBlock('```ts\nconst a = 1;')).toBe('const a = 1;');
    expect(extractCodeBlock('const a = 1;')).toBe('const a = 1;');
  });
});

describe('provider retry policy', () => {
  it('parses Retry-After as seconds', () => {
    expect(parseRetryAfter('5')).toBe(5000);
    expect(parseRetryAfter('0')).toBe(0);
  });

  it('parses Retry-After as an HTTP date', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now)).toBe(10_000);
  });

  it('caps a hostile Retry-After so it cannot stall the request', () => {
    expect(parseRetryAfter('999999')).toBe(20_000);
  });

  it('ignores absent or unparseable values', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});

describe('advanced response surface', () => {
  it('reports context selection, usage, and repair state', async () => {
    const res = await runCodeOnlyAI({
      prompt: 'Add refresh token support to getUser in user.ts',
      activeFilename: 'server/routes/user.ts',
      activeCode: "import { signJWT } from './jwt';\nexport function getUser(id: string) { return { id, token: signJWT({ id }) }; }",
      projectFiles: [
        {
          filename: 'server/routes/jwt.ts',
          language: 'typescript',
          content: "export function signJWT(p: object) { return 'x'; }",
        },
        { filename: 'docs/readme.md', language: 'markdown', content: '# hi' },
      ],
    });

    expect(res.context).toBeDefined();
    expect(res.context?.files.map((file) => file.filename)).toContain('server/routes/jwt.ts');
    expect(res.context?.dropped).toContain('docs/readme.md');
    expect(res.context?.strategy).toBe('relevance-ranked');
    expect(res.usage?.modelCalls).toBeGreaterThanOrEqual(1);
    expect(typeof res.intelligence?.converged).toBe('boolean');
  });

  it('counts at least one model call and reports tokens', async () => {
    const res = await runCodeOnlyAI({ prompt: 'Write a binary search function in TypeScript' });
    expect(res.usage?.modelCalls).toBe(1);
    expect(res.usage?.completionTokens).toBeGreaterThan(0);
    expect(res.usage?.totalTokens).toBeGreaterThan(0);
  });
});

describe('advanced coding skills (AST transforms, blueprints, and static analysis)', () => {
  it('injects runtime input validation guards from TypeScript parameter annotations', async () => {
    const res = await runCodeOnlyAI({
      prompt: 'Add runtime input validation guards',
      mode: 'refactor',
      language: 'typescript',
      activeCode: 'export function createOrder(userId: string, quantity: number, tags: string[]): string {\n  return `${userId}:${quantity}:${tags.length}`;\n}',
    });

    expect(res.allowed).toBe(true);
    expect(res.intelligence?.intent).toBe('ast_input_validation');
    expect(res.rawCode).toContain("typeof userId !== \"string\"");
    expect(res.rawCode).toContain('!Number.isFinite(quantity)');
    expect(res.rawCode).toContain('!Array.isArray(tags)');
    expect(res.rawCode).toContain('throw new TypeError');
  });

  it('adds exponential backoff retry and execution timing wrappers via AST follow-up skills', async () => {
    const baseCode = 'export async function fetchProfile(id: string): Promise<string> {\n  return id;\n}';

    const retryRes = await runCodeOnlyAI({
      prompt: 'Add retry with exponential backoff',
      mode: 'refactor',
      language: 'typescript',
      activeCode: baseCode,
    });
    expect(retryRes.allowed).toBe(true);
    expect(retryRes.intelligence?.intent).toBe('ast_retry_backoff');
    expect(retryRes.rawCode).toContain('export async function withRetry');
    expect(retryRes.rawCode).toContain('retried_fetchProfile');

    const timingRes = await runCodeOnlyAI({
      prompt: 'Add timing instrumentation',
      mode: 'refactor',
      language: 'typescript',
      activeCode: baseCode,
    });
    expect(timingRes.allowed).toBe(true);
    expect(timingRes.intelligence?.intent).toBe('ast_timing_instrumentation');
    expect(timingRes.rawCode).toContain('export function withTiming');
    expect(timingRes.rawCode).toContain('timed_fetchProfile');
  });

  it('transpiles Python functions with type annotations into TypeScript', async () => {
    const pyCode = [
      'def calculate_discount(price: float, rate: float = 0.1) -> float:',
      '    if rate <= 0:',
      '        return price',
      '    return price * (1 - rate)',
    ].join('\n');

    const tsRes = await runCodeOnlyAI({
      prompt: 'Convert to TypeScript',
      mode: 'refactor',
      language: 'python',
      activeCode: pyCode,
    });

    expect(tsRes.allowed).toBe(true);
    expect(tsRes.intelligence?.intent).toBe('cross_language_transpile_py_to_ts');
    expect(tsRes.files[0].filename).toBe('main.ts');
    expect(tsRes.rawCode).toContain('export function calculate_discount(price: number, rate: number = 0.1): number');
  });

  it('synthesizes Circuit Breaker, FSM, Topological Sort, Disjoint Set, Cursor Pagination, and HMAC Verifier blueprints', async () => {
    const cbRes = await runCodeOnlyAI({
      prompt: 'Build a TypeScript Circuit Breaker for fault tolerance',
    });
    expect(cbRes.allowed).toBe(true);
    expect(cbRes.files[0].filename).toBe('circuitBreaker.ts');
    expect(cbRes.rawCode).toContain('export class CircuitBreaker');
    expect(cbRes.rawCode).toContain("'HALF_OPEN'");

    const fsmRes = await runCodeOnlyAI({
      prompt: 'Build a typed Finite State Machine in TypeScript',
    });
    expect(fsmRes.allowed).toBe(true);
    expect(fsmRes.files[0].filename).toBe('stateMachine.ts');
    expect(fsmRes.rawCode).toContain('export class StateMachine');
    expect(fsmRes.rawCode).toContain('canTransition(');

    const dagRes = await runCodeOnlyAI({
      prompt: 'Implement topological sort for a DAG task scheduler in TypeScript',
    });
    expect(dagRes.allowed).toBe(true);
    expect(dagRes.files[0].filename).toBe('dagScheduler.ts');
    expect(dagRes.rawCode).toContain('export function topologicalSort');
    expect(dagRes.rawCode).toContain('Cycle detected in DAG dependency graph');

    const dsuRes = await runCodeOnlyAI({
      prompt: 'Implement a Disjoint Set Union-Find data structure in Python',
    });
    expect(dsuRes.allowed).toBe(true);
    expect(dsuRes.files[0].filename).toBe('disjoint_set.py');
    expect(dsuRes.rawCode).toContain('class DisjointSet');

    const pageRes = await runCodeOnlyAI({
      prompt: 'Implement cursor pagination helper in TypeScript',
    });
    expect(pageRes.allowed).toBe(true);
    expect(pageRes.files[0].filename).toBe('pagination.ts');
    expect(pageRes.rawCode).toContain('export function paginateByCursor');

    const hmacRes = await runCodeOnlyAI({
      prompt: 'Implement timing-safe HMAC webhook signature verification in TypeScript',
    });
    expect(hmacRes.allowed).toBe(true);
    expect(hmacRes.files[0].filename).toBe('webhookVerifier.ts');
    expect(hmacRes.rawCode).toContain('verifyWebhookSignature');
    expect(hmacRes.rawCode).toContain('timingSafeEqual');
  });

  it('detects prototype pollution, weak crypto digests, and regex compilation inside loops', async () => {
    const secRes = await runCodeOnlyAI({
      prompt: 'Run a security review of this code',
      mode: 'security',
      language: 'typescript',
      activeFilename: 'src/crypto.ts',
      activeCode: [
        "import crypto from 'node:crypto';",
        'export function unsafeMerge(target: any, payload: any) {',
        '  target.__proto__ = payload;',
        "  return crypto.createHash('md5').update('secret').digest('hex');",
        '}',
      ].join('\n'),
    });

    expect(secRes.allowed).toBe(true);
    const secReport = JSON.parse(secRes.files[0].content);
    expect(secReport.findings.some((f: { rule: string }) => f.rule === 'prototype-pollution')).toBe(true);
    expect(secReport.findings.some((f: { rule: string }) => f.rule === 'weak-crypto')).toBe(true);

    const perfRes = await runCodeOnlyAI({
      prompt: 'Run a performance review of this code',
      mode: 'performance',
      language: 'typescript',
      activeFilename: 'src/matcher.ts',
      activeCode: [
        'export function matchAll(lines: string[], pattern: string): number {',
        '  let hits = 0;',
        '  for (const line of lines) {',
        "    const rx = new RegExp(pattern, 'i');",
        '    if (rx.test(line)) hits += 1;',
        '  }',
        '  return hits;',
        '}',
      ].join('\n'),
    });

    expect(perfRes.allowed).toBe(true);
    const perfReport = JSON.parse(perfRes.files[0].content);
    expect(perfReport.findings.some((f: { rule: string }) => f.rule === 'regex-in-loop')).toBe(true);
  });
});

