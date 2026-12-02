import { beforeEach, describe, expect, it } from 'vitest';
import {
  accuracyReport,
  deriveRules,
  exportLearning,
  getOutcomes,
  getParked,
  importLearning,
  recordOutcome,
  renderGuidance,
  resetLearning,
  type OutcomeSample,
} from '../src/core/evolution.js';
import { runCodeOnlyAI } from '../src/core/index.js';

function sample(overrides: Partial<OutcomeSample> = {}): Omit<OutcomeSample, 'seq' | 'at'> {
  return {
    provider: 'openai',
    mode: 'generate',
    language: 'typescript',
    allowed: true,
    healedIssues: 1,
    repairRounds: 0,
    rejectedRewrites: 0,
    converged: true,
    verification: 'passed',
    remainingIssues: 0,
    stuckRules: [],
    contextFiles: 3,
    contextDropped: 0,
    contextTruncated: 0,
    contextTokens: 1000,
    contextBudget: 6000,
    modelCalls: 1,
    durationMs: 3000,
    ...overrides,
  };
}

const failing = () =>
  sample({
    converged: false,
    verification: 'failed',
    remainingIssues: 2,
    rejectedRewrites: 1,
    repairRounds: 0,
    stuckRules: ['ts-2304'],
    contextTokens: 5800,
  });

describe('self-evolution', () => {
  beforeEach(() => resetLearning());

  it('learns nothing without data', () => {
    expect(deriveRules()).toHaveLength(0);
    expect(accuracyReport().trend).toBe('insufficient-data');
    expect(renderGuidance([])).toBe('');
  });

  it('requires enough samples before changing behaviour', () => {
    for (let i = 0; i < 4; i++) recordOutcome(failing());
    // Below the evidence threshold nothing is applied.
    expect(deriveRules()).toHaveLength(0);
  });

  it('stops shrinking context once the provider recovers', () => {
    for (let i = 0; i < 6; i++) recordOutcome(failing());
    expect(deriveRules().map((rule) => rule.id)).toContain('tighten-context-weak-provider');

    // 12 clean runs fill the recency window, so the compensating rule expires.
    for (let i = 0; i < 12; i++) recordOutcome(sample());
    expect(deriveRules().map((rule) => rule.id)).not.toContain('tighten-context-weak-provider');
  });

  it('derives a rule about the rule that survives repair most', () => {
    for (let i = 0; i < 6; i++) {
      recordOutcome(sample({ stuckRules: ['ts-2304'], remainingIssues: 1, converged: false }));
    }
    const rule = deriveRules().find((candidate) => candidate.category === 'avoid_rules');
    expect(rule?.id).toBe('preempt-ts-2304');
    expect(rule?.evidence.support).toBeGreaterThan(0);
  });

  it('caps how many rules may apply at once', () => {
    for (let i = 0; i < 12; i++) {
      recordOutcome(
        sample({
          converged: false,
          rejectedRewrites: 1,
          remainingIssues: 3,
          stuckRules: ['ts-2304', 'ts-2339'],
          healedIssues: 2,
          repairRounds: 1,
          contextTokens: 5800,
        })
      );
    }
    expect(deriveRules().length).toBeLessThanOrEqual(4);
  });

  it('is deterministic: same history, same rules', () => {
    for (let i = 0; i < 6; i++) recordOutcome(failing());
    expect(JSON.stringify(deriveRules())).toBe(JSON.stringify(deriveRules()));
  });

  it('never learns from requests that were refused', () => {
    for (let i = 0; i < 10; i++) recordOutcome(sample({ allowed: false, converged: false }));
    expect(deriveRules()).toHaveLength(0);
    expect(accuracyReport().total).toBe(0);
  });

  it('reports an improving trend when outcomes get better', () => {
    for (let i = 0; i < 6; i++) recordOutcome(sample({ converged: false }));
    for (let i = 0; i < 6; i++) recordOutcome(sample({ converged: true }));
    const report = accuracyReport();
    expect(report.trend).toBe('improving');
    expect(report.rate).toBeGreaterThan(0);
  });

  it('reports a declining trend when outcomes get worse', () => {
    for (let i = 0; i < 6; i++) recordOutcome(sample({ converged: true }));
    for (let i = 0; i < 6; i++) recordOutcome(sample({ converged: false }));
    expect(accuracyReport().trend).toBe('declining');
  });

  it('renders guidance only for active rules', () => {
    for (let i = 0; i < 6; i++) recordOutcome(failing());
    const rules = deriveRules();
    const guidance = renderGuidance(rules);
    expect(guidance).toContain('LEARNED BEHAVIOUR');
    expect(guidance.split('\n').length).toBe(rules.filter((rule) => rule.active).length + 1);
  });

  it('bounds memory to a rolling window', () => {
    for (let i = 0; i < 260; i++) recordOutcome(sample());
    expect(getOutcomes().length).toBeLessThanOrEqual(200);
    // Sequence numbers keep counting even as old samples fall out.
    expect(getOutcomes()[getOutcomes().length - 1].seq).toBe(260);
  });
});

describe('self-evolution in the pipeline', () => {
  beforeEach(() => resetLearning());

  it('reports the evolution state on every run', async () => {
    const res = await runCodeOnlyAI({ prompt: 'Write a binary search function in TypeScript' });
    expect(res.allowed).toBe(true);
    expect(res.evolution).toBeDefined();
    expect(Array.isArray(res.evolution?.rules)).toBe(true);
    expect(res.evolution?.sampleCount).toBeGreaterThanOrEqual(1);
  });

  it('records outcomes across runs and starts applying rules', async () => {
    // The local engine converges, so this proves recording works without
    // inventing failures: samples accumulate and are reported.
    for (let i = 0; i < 3; i++) {
      await runCodeOnlyAI({ prompt: `Write a helper function number ${i} in TypeScript` });
    }
    expect(getOutcomes().length).toBe(3);
    const res = await runCodeOnlyAI({ prompt: 'Write a sort function in TypeScript' });
    expect(res.evolution?.sampleCount).toBe(4);
  });

  it('a learning failure never fails the request', async () => {
    // Seed one valid sample, then poison the history with entries whose fields are
    // undefined at runtime. deriveRules must not throw through the pipeline.
    recordOutcome(sample());
    const list = getOutcomes() as OutcomeSample[];
    list.push({} as OutcomeSample, {} as OutcomeSample);
    recordOutcome(failing());

    // Either the run succeeds with evolution state, or it succeeds without it —
    // what must never happen is a thrown request.
    const res = await runCodeOnlyAI({ prompt: 'Write a queue in TypeScript' });
    expect(res.allowed).toBe(true);
    expect(res.files.length).toBeGreaterThan(0);
  });
});

describe('learning persistence', () => {
  beforeEach(() => resetLearning());

  it('survives a reload: export, wipe, import gives identical rules', () => {
    for (let i = 0; i < 6; i++) recordOutcome(failing());
    const before = deriveRules().map((rule) => rule.id);

    // Simulate a page reload.
    const snapshot = JSON.parse(JSON.stringify(exportLearning()));
    resetLearning();
    expect(deriveRules()).toHaveLength(0);

    const result = importLearning(snapshot);
    expect(result.restored).toBe(6);
    expect(deriveRules().map((rule) => rule.id)).toEqual(before);
  });

  it('keeps sequence numbers increasing after a restore', () => {
    for (let i = 0; i < 3; i++) recordOutcome(sample());
    const snapshot = exportLearning();
    resetLearning();
    importLearning(snapshot);
    const next = recordOutcome(sample());
    expect(next.seq).toBeGreaterThan(3);
  });

  it('rejects corrupt and foreign payloads instead of throwing', () => {
    for (const payload of [
      null,
      'a string',
      42,
      { version: 2, samples: [] },
      { version: 1, samples: 'not an array' },
      { version: 1, samples: [{}, { seq: 'x' }] },
    ]) {
      expect(() => importLearning(payload)).not.toThrow();
      expect(deriveRules()).toHaveLength(0);
    }
  });

  it('skips individual malformed samples but keeps the valid ones', () => {
    const good = recordOutcome(sample());
    const snapshot = exportLearning();
    const mixed = {
      version: 1 as const,
      sequence: snapshot.sequence,
      samples: [good, {} as OutcomeSample, { ...good, neverHeardOf: true } as OutcomeSample],
    };
    const result = importLearning(mixed);
    // The corrupt entry is dropped; the two structurally valid ones remain.
    expect(result.skipped).toBe(1);
    expect(result.restored).toBe(2);
  });

  it('caps restored history to the rolling window', () => {
    const many = Array.from({ length: 400 }, (_, index) => ({
      ...sample(),
      seq: index + 1,
      at: Date.now(),
    }));
    importLearning({ version: 1, samples: many, sequence: 400 });
    expect(getOutcomes().length).toBeLessThanOrEqual(200);
  });
});

/**
 * The adaptation loop proper: a rule is only trusted if outcomes measured while
 * it was live beat outcomes measured without it. These tests exist to catch the
 * failure mode where "self-evolution" is decorative — a rule that is derived,
 * applied and reported while never being evaluated.
 */
describe('adaptation is judged on measured outcomes', () => {
  beforeEach(() => resetLearning());

  /** Runs where the rule was in force. */
  const withRule = (id: string, overrides: Partial<OutcomeSample> = {}) =>
    sample({ appliedRules: [id], ...overrides });
  /** Runs where it was not. */
  const withoutRule = (overrides: Partial<OutcomeSample> = {}) =>
    sample({ appliedRules: [], ...overrides });

  /** A run that still exhibits the type-symbol weakness, so the rule stays derivable. */
  const weak = (overrides: Partial<OutcomeSample> = {}) => ({
    converged: false,
    verification: 'failed',
    remainingIssues: 2,
    rejectedRewrites: 1,
    stuckRules: ['ts-2304'],
    ...overrides,
  });

  const find = (rules: ReturnType<typeof deriveRules>, id: string) =>
    rules.find((rule) => rule.id === id);

  it('puts a new rule on trial without pretending it works', () => {
    for (let i = 0; i < 6; i += 1) recordOutcome(withoutRule(weak()));
    const rule = find(deriveRules(), 'prefer-type-files');

    expect(rule?.active).toBe(true);
    expect(rule?.trial?.verdict).toBe('trial');
    // No baseline-versus-applied comparison is possible yet, and the system says so.
    expect(rule?.trial?.delta).toBeNull();
  });

  it('keeps a rule that measurably beats abstaining', () => {
    for (let i = 0; i < 6; i += 1) recordOutcome(withRule('prefer-type-files'));
    for (let i = 0; i < 6; i += 1) recordOutcome(withoutRule(weak()));

    const rule = find(deriveRules(), 'prefer-type-files');
    expect(rule?.trial?.verdict).toBe('kept');
    expect(rule?.trial?.delta).toBeGreaterThan(0);
    expect(rule?.active).toBe(true);
  });

  it('reverts a rule that makes outcomes worse, and says why', () => {
    for (let i = 0; i < 6; i += 1) recordOutcome(withoutRule());
    for (let i = 0; i < 8; i += 1) recordOutcome(withRule('prefer-type-files', weak()));

    const rule = find(deriveRules(), 'prefer-type-files');
    expect(rule?.active).toBe(false);
    expect(rule?.trial?.verdict).toBe('reverted');
    expect(getParked().map((entry) => entry.id)).toContain('prefer-type-files');
    // The explanation must quote the measurement, not assert an opinion.
    expect(getParked()[0]?.reason).toMatch(/%/);
  });

  it('never calls a zero-gain rule a success', () => {
    // Applied a lot, but exactly as often successful as when it was absent.
    for (let i = 0; i < 8; i += 1) recordOutcome(withoutRule(weak()));
    for (let i = 0; i < 14; i += 1) recordOutcome(withRule('prefer-type-files', weak()));

    const rule = find(deriveRules(), 'prefer-type-files');
    expect(rule?.trial?.verdict).not.toBe('kept');
    expect(rule?.active).toBe(false);
  });

  it('revives a suppressed rule when fresh evidence shows it now helps', () => {
    // Phase 1: it hurt, so it is suppressed.
    for (let i = 0; i < 6; i += 1) recordOutcome(withoutRule());
    for (let i = 0; i < 8; i += 1) recordOutcome(withRule('prefer-type-files', weak()));
    expect(find(deriveRules(), 'prefer-type-files')?.active).toBe(false);

    // Phase 2: the world changed — runs without it now fail and runs with it pass.
    resetLearning();
    for (let i = 0; i < 6; i += 1) recordOutcome(withRule('prefer-type-files'));
    for (let i = 0; i < 8; i += 1) recordOutcome(withoutRule(weak()));

    const rule = find(deriveRules(), 'prefer-type-files');
    expect(rule?.active).toBe(true);
    expect(rule?.trial?.verdict).toBe('kept');
  });

  it('makes the same decision twice on the same history', () => {
    for (let i = 0; i < 5; i += 1) recordOutcome(withoutRule());
    for (let i = 0; i < 7; i += 1) recordOutcome(withRule('prefer-type-files', weak()));
    const first = deriveRules().map((rule) => [rule.id, rule.active, rule.trial?.verdict, rule.trial?.delta]);
    const second = deriveRules().map((rule) => [rule.id, rule.active, rule.trial?.verdict, rule.trial?.delta]);
    expect(first).toEqual(second);
  });

  it('reports the measured before/after only once both sides exist', () => {
    // Only adapted runs so far: a comparison would be a guess, so it is withheld.
    for (let i = 0; i < 4; i += 1) recordOutcome(withRule('prefer-type-files'));
    expect(accuracyReport().baselineRate).toBeNull();

    for (let i = 0; i < 4; i += 1) recordOutcome(withoutRule());
    const report = accuracyReport();
    expect(report.adaptedRate).toBe(1);
    expect(report.baselineRate).toBe(1);
  });

  it('attributes a run to a rule only when that rule shaped it', async () => {
    const res = await runCodeOnlyAI({ prompt: 'Write a debounce helper in TypeScript' });
    expect(res.evolution?.applied).toEqual(expect.any(Array));
    // Whatever is claimed as applied must also be reported as active, never invented.
    const active = new Set((res.evolution?.rules ?? []).filter((r) => r.active).map((r) => r.id));
    for (const id of res.evolution?.applied ?? []) expect(active.has(id)).toBe(true);
  });
});
