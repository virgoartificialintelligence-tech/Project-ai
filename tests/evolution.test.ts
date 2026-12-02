import { beforeEach, describe, expect, it } from 'vitest';
import {
  accuracyReport,
  deriveRules,
  exportLearning,
  getOutcomes,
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
