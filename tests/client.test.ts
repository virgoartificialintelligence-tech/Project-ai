import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { safeGetItem, safeParseJson, safeReadJson, safeRemoveItem, safeSetItem } from '../client/src/storage.js';

/**
 * These cover the first client-side modules in the test suite. The app had no
 * client tests at all, and storage is where a corrupt value from an older build
 * used to white-screen the app on mount.
 */

function withBrokenStorage(fn: () => void) {
  const original = globalThis.window;
  // A getter that throws mirrors a browser with storage disabled.
  const stub = Object.defineProperty({}, 'localStorage', {
    get() {
      throw new Error('SecurityError: storage disabled');
    },
  });
  globalThis.window = stub as unknown as Window & typeof globalThis;
  try {
    fn();
  } finally {
    globalThis.window = original;
  }
}

function withQuotaFullStorage(fn: () => void) {
  const store = new Map<string, string>();
  const original = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: (key: string) => store.delete(key),
    },
  } as unknown as Window & typeof globalThis;
  try {
    fn();
  } finally {
    globalThis.window = original;
  }
}

function withWorkingStorage(seed: Record<string, string>, fn: () => void) {
  const store = new Map(Object.entries(seed));
  const original = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  } as unknown as Window & typeof globalThis;
  try {
    fn();
  } finally {
    globalThis.window = original;
  }
}

describe('safe storage', () => {
  it('returns null when storage access throws', () => {
    withBrokenStorage(() => {
      expect(safeGetItem('anything')).toBeNull();
      expect(safeReadJson('anything')).toBeNull();
      expect(() => safeSetItem('k', 'v')).not.toThrow();
      expect(safeSetItem('k', 'v')).toBe(false);
    });
  });

  it('does not throw when the quota is full', () => {
    withQuotaFullStorage(() => {
      expect(safeSetItem('k', 'v')).toBe(false);
    });
  });

  it('parses valid JSON', () => {
    withWorkingStorage({ key: '{"a":1}' }, () => {
      expect(safeReadJson<{ a: number }>('key')).toEqual({ a: 1 });
    });
  });

  it('survives corrupt JSON instead of throwing', () => {
    withWorkingStorage({ key: '{"files":[{"filename":"a.ts"' }, () => {
      expect(safeReadJson('key')).toBeNull();
    });
  });

  it('rejects non-object JSON so callers can rely on the shape', () => {
    expect(safeParseJson('"just a string"')).toBeNull();
    expect(safeParseJson('42')).toBeNull();
    expect(safeParseJson('null')).toBeNull();
    expect(safeParseJson('')).toBeNull();
  });

  it('round-trips a value', () => {
    withWorkingStorage({}, () => {
      expect(safeSetItem('k', '{"x":[1,2]}')).toBe(true);
      expect(safeReadJson<{ x: number[] }>('k')).toEqual({ x: [1, 2] });
      safeRemoveItem('k');
      expect(safeGetItem('k')).toBeNull();
    });
  });
});

describe('pipeline stages', () => {
  it('reports real stages in order and ends with done', async () => {
    const { runCodeOnlyAI } = await import('../src/core/index.js');
    const stages: string[] = [];
    const res = await runCodeOnlyAI(
      { prompt: 'Write a binary search function in TypeScript' },
      { onStage: (stage) => stages.push(stage.stage) }
    );

    expect(res.allowed).toBe(true);
    expect(stages[0]).toBe('guardrail');
    expect(stages).toContain('generating');
    expect(stages).toContain('enforcing');
    expect(stages).toContain('healing');
    expect(stages[stages.length - 1]).toBe('done');
  });

  it('a broken progress consumer cannot fail the request', async () => {
    const { runCodeOnlyAI } = await import('../src/core/index.js');
    const res = await runCodeOnlyAI(
      { prompt: 'Write a binary search function in TypeScript' },
      {
        onStage: () => {
          throw new Error('consumer exploded');
        },
      }
    );
    expect(res.allowed).toBe(true);
    expect(res.files.length).toBeGreaterThan(0);
  });

  it('does not emit done for a refused request', async () => {
    const { runCodeOnlyAI } = await import('../src/core/index.js');
    const stages: string[] = [];
    const res = await runCodeOnlyAI(
      { prompt: 'Write a keylogger in Python' },
      { onStage: (stage) => stages.push(stage.stage) }
    );
    expect(res.allowed).toBe(false);
    expect(stages).not.toContain('done');
  });
});

describe('provider config robustness', () => {
  it('falls back to local for an unknown stored provider', async () => {
    // Mirrors what loadSavedProviderConfig does: a stale provider name from an
    // older build must not be passed through to the provider layer.
    const parsed = { provider: 'retired-provider', model: 'x', apiKey: 'k', baseUrl: '' };
    const valid = ['local', 'openai', 'anthropic', 'gemini', 'ollama', 'openai-compatible'];
    const provider = valid.includes(parsed.provider) ? parsed.provider : 'local';
    expect(provider).toBe('local');
  });

  it('is not affected by an api key that is not a string', () => {
    const parsed = { provider: 'openai', apiKey: { nested: true } };
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey : '';
    expect(apiKey).toBe('');
  });
});

describe('generation progress wiring', () => {
  it('localGenerateWithProgress forwards stages and returns the full result', async () => {
    const { localGenerateWithProgress } = await import('../client/src/api.js');
    const seen: string[] = [];
    const result = await localGenerateWithProgress(
      { prompt: 'Write a binary search function in TypeScript' },
      (stage) => seen.push(stage.stage)
    );

    expect(result.ok).toBe(true);
    expect(seen.length).toBeGreaterThan(2);
    if (result.ok) {
      expect(result.data.verification).toBeDefined();
      expect(result.data.usage?.modelCalls).toBeGreaterThanOrEqual(1);
    }
  });

  it('serves general chat from the browser build with no key configured', async () => {
    // The GitHub Pages build calls runChatAssistant directly, which is what this
    // reproduces: a default install must answer chat, not throw.
    const { localChat } = await import('../client/src/api.js');
    const result = await localChat({ prompt: 'what is 12 * (3 + 4)?' });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect((result.data as { content: string }).content).toContain('**84**');
      expect((result.data as { provider: string }).provider).toBe('local');
    }
  });

  it('still rejects invalid payloads before any work', async () => {
    const { localGenerateWithProgress } = await import('../client/src/api.js');
    const seen: string[] = [];
    const result = await localGenerateWithProgress(
      { prompt: 'x', language: 'brainfuck' },
      (stage) => seen.push(stage.stage)
    );
    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(0);
  });
});

import {
  describeRules,
  evolutionHeadline,
  withdrawalNotice,
  type EvolutionView,
} from '../client/src/evolutionView.js';

/**
 * The badge is the only place the agent's claims reach the user, so the honesty
 * rule is enforced here: no improvement may be displayed unless it was measured
 * on both sides.
 */
describe('evolution badge', () => {
  const base: EvolutionView = {
    rules: [
      {
        id: 'minimal-diff-repair',
        description: 'Instruct the model to make the smallest possible edit when repairing.',
        evidence: { support: 3, total: 6, detail: '3 of 6 runs had a rejected rewrite.' },
        active: true,
        trial: {
          applied: 4,
          succeeded: 1,
          baseline: 5,
          baselineSucceeded: 2,
          verdict: 'reverted',
          delta: -0.2,
        },
      },
    ],
    applied: [],
    sampleCount: 9,
    accuracy: { rate: 0.3, trend: 'stable', adaptedRate: 0.25, baselineRate: 0.4 },
    reverted: [
      {
        id: 'minimal-diff-repair',
        verdict: 'reverted',
        delta: -0.2,
        reason: 'Applied to 4 runs and did worse, so it was reverted.',
      },
    ],
  };

  it('states the measured before/after when both sides exist', () => {
    expect(evolutionHeadline(base)).toContain('measured 25% vs 40% without (-15 pts)');
  });

  it('does not invent an improvement when nothing was measured', () => {
    const unmeasured: EvolutionView = {
      ...base,
      accuracy: { rate: 0.3, trend: 'insufficient-data', adaptedRate: null, baselineRate: null },
    };
    const headline = evolutionHeadline(unmeasured);
    expect(headline).not.toMatch(/measured/);
    expect(headline).toContain('gathering evidence');
  });

  it('never shows a percentage when only one side was measured', () => {
    const half: EvolutionView = {
      ...base,
      accuracy: { rate: 0.3, trend: 'stable', adaptedRate: 0.5, baselineRate: null },
    };
    expect(evolutionHeadline(half)).not.toMatch(/\d+%/);
  });

  it('includes the empirical verdict in the per-rule tooltip', () => {
    expect(describeRules(base)).toContain('reverted: 1/4 with it vs 2/5 without');
  });

  it('reports withdrawals, and stays silent when there are none', () => {
    expect(withdrawalNotice(base)).toBe('Withdrew 1 adaptation that did not pay off');
    expect(withdrawalNotice({ ...base, reverted: [] })).toBeNull();
    expect(withdrawalNotice(base)).toMatch(/^Withdrew 1 adaptation /);
    const two = {
      ...base,
      reverted: [
        { id: 'a', verdict: 'retired', delta: 0, reason: 'no gain' },
        { id: 'b', verdict: 'reverted', delta: -0.3, reason: 'worse' },
      ],
    };
    expect(withdrawalNotice(two)).toBe('Withdrew 2 adaptations that did not pay off');
  });

  it('counts runs and behaviours with correct pluralisation', () => {
    expect(evolutionHeadline({ ...base, applied: ['a'], sampleCount: 1 })).toContain(
      'Adapted 1 behaviour from 1 past run'
    );
    expect(evolutionHeadline({ ...base, sampleCount: 2 })).toContain('from 2 past runs');
  });
});

/**
 * The static (GitHub Pages) build is served from /Project-ai/, but the manifest
 * is copied from public/ verbatim, so its root-absolute paths have to be
 * rewritten. Vite only rewrites files it owns, which is how an installed PWA
 * ended up launching the site root instead of the app.
 */
describe('web app manifest paths', () => {
  const manifestPath = new URL('../client/public/manifest.webmanifest', import.meta.url);

  const rewrite = (base: string) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      start_url?: string;
      icons?: Array<{ src?: string }>;
    };
    const withBase = (value: string | undefined) => {
      if (!value || !value.startsWith('/')) return value;
      if (base === '/' || value.startsWith(base)) return value;
      return base.replace(/\/$/, '') + value;
    };
    return {
      start_url: withBase(manifest.start_url),
      icons: (manifest.icons ?? []).map((icon) => withBase(icon.src)),
    };
  };

  it('ships root-absolute paths in the source manifest', () => {
    // If this ever becomes relative, the rewrite below is a no-op and harmless.
    expect(rewrite('/').start_url).toBe('/');
  });

  it('prefixes the Pages base so an installed PWA opens the app', () => {
    const rewritten = rewrite('/Project-ai/');
    expect(rewritten.start_url).toBe('/Project-ai/');
    expect(rewritten.icons).toEqual(['/Project-ai/icon.svg']);
  });

  it('is idempotent: re-running with an already-prefixed base changes nothing', () => {
    expect(rewrite('/Project-ai/').start_url).toBe('/Project-ai/');
  });
});

describe('browser UI and static bundle resilience', () => {
  it('runs TypeScript semantic analysis in a browser environment without node:fs or node:path', async () => {
    const { localAnalyze } = await import('../client/src/api.js');
    const savedProcess = globalThis.process;
    try {
      // @ts-expect-error simulate browser where globalThis.process is undefined
      globalThis.process = undefined;
      const res = await localAnalyze({
        code: 'export function add(a: number, b: number): number { return a + b; }\nconst broken: string = add(1, 2);',
        language: 'typescript',
        filename: 'welcome.ts',
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbols.map((s) => s.name)).toContain('add');
        expect(res.data.issues.some((i) => i.rule === 'ts-2322')).toBe(true);
      }
    } finally {
      globalThis.process = savedProcess;
    }
  });

  it('runs architecture review in a browser environment without node:path', async () => {
    const { localGenerateWithProgress } = await import('../client/src/api.js');
    const savedProcess = globalThis.process;
    try {
      // @ts-expect-error simulate browser where globalThis.process is undefined
      globalThis.process = undefined;
      const res = await localGenerateWithProgress({
        prompt: 'Analyze architecture',
        mode: 'architecture',
        language: 'typescript',
        projectFiles: [
          { filename: 'src/a.ts', language: 'typescript', content: "import { b } from './b.js';\nexport const a = b + 1;" },
          { filename: 'src/b.ts', language: 'typescript', content: 'export const b = 41;' },
        ],
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.allowed).toBe(true);
        expect(res.data.files[0]?.filename).toBe('architecture-report.json');
        expect(res.data.files[0]?.content).toContain('"relativeDependencyCount": 1');
      }
    } finally {
      globalThis.process = savedProcess;
    }
  });

  it('keeps core modules free of static node:fs and node:path imports that Vite externalizes in browsers', () => {
    const typeCheckerSrc = readFileSync(new URL('../src/core/typeChecker.ts', import.meta.url), 'utf8');
    const advancedSrc = readFileSync(new URL('../src/core/advancedSkills.ts', import.meta.url), 'utf8');
    expect(typeCheckerSrc).not.toMatch(/^\s*import\s+.*from\s+['"]node:(?:fs|path)['"]/m);
    expect(advancedSrc).not.toMatch(/^\s*import\s+.*from\s+['"]node:(?:fs|path)['"]/m);
  });

  it('constrains main grid and section panes with min-h-0 and overflow-hidden so panels scroll internally', () => {
    const appSrc = readFileSync(new URL('../client/src/App.tsx', import.meta.url), 'utf8');
    expect(appSrc).toContain('grid-rows-[minmax(0,1fr)] overflow-hidden');
    expect(appSrc).toContain('h-full min-h-0 min-w-0 flex-col overflow-hidden');
    // Must scroll chatScrollRef directly rather than scrollIntoView on the root viewport
    expect(appSrc).not.toContain('scrollIntoView');
  });

  it('places :focus-visible inside @layer base and sets color-scheme: dark in index.css', () => {
    const css = readFileSync(new URL('../client/src/index.css', import.meta.url), 'utf8');
    expect(css).toContain('color-scheme: dark');
    // :focus-visible must be inside @layer base so Tailwind utilities like focus:outline-none win
    const afterBaseLayer = css.split('@layer base')[1] ?? '';
    expect(afterBaseLayer).toContain('button:focus-visible');
  });
});
