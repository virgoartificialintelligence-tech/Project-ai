/**
 * Self-evolution: turn outcome history into a small, inspectable set of behaviour
 * rules that change how future runs are executed.
 *
 * This is deliberately *not* model fine-tuning. The system observes what actually
 * happened on real runs (which fixes a rewrite never landed, which mode kept
 * needing repair, what context hit the budget), distils that into a handful of
 * rules, and applies them to the next run. Every rule carries the evidence that
 * produced it, and nothing is applied without enough samples.
 *
 * Design constraints that make this safe:
 *  - Deterministic: the same history always yields the same rules.
 *  - Bounded: at most one rule per category, and a hard cap overall.
 *  - Evidence-gated: a category needs MIN_SAMPLES observations before it may
 *    change behaviour; below that the system keeps gathering data.
 *  - Reversible: `resetLearning()` discards everything.
 *  - Honest: a rule that stops holding is dropped on the next derivation.
 */

export type RuleCategory =
  | 'version'
  | 'include_types'
  | 'tighten_context'
  | 'fix_heal'
  | 'verify_repair'
  | 'avoid_rules';

export interface EvolutionRule {
  id: string;
  category: RuleCategory;
  /** One-line statement of the behaviour change. */
  description: string;
  /** Samples that produced it, and what they showed. */
  evidence: { support: number; total: number; detail: string };
  /** Applied to the next run; false when evidence is too thin. */
  active: boolean;
  /** How the pipeline consumes it. */
  effect: Record<string, number | boolean | string>;
}

export interface OutcomeSample {
  /** Monotonic counter assigned on record. */
  seq: number;
  at: number;
  provider: string;
  mode: string;
  language: string;
  /** Was the request allowed through the guardrail. */
  allowed: boolean;
  /** Verified fixes only. */
  healedIssues: number;
  repairRounds: number;
  /** Model rewrites attempted and rejected by the repair loop. */
  rejectedRewrites: number;
  converged: boolean;
  verification: string;
  /** Issues remaining after healing. */
  remainingIssues: number;
  /** Rules reported by the analyzer that the fixer could not repair. */
  stuckRules: string[];
  contextFiles: number;
  contextDropped: number;
  contextTruncated: number;
  contextTokens: number;
  contextBudget: number;
  modelCalls: number;
  durationMs: number;
}

const MAX_SAMPLES = 200;
const MIN_SAMPLES = 5;
const MAX_ACTIVE_RULES = 4;

let samples: OutcomeSample[] = [];
let sequence = 0;

/** Records one run's outcome. The only input to the learning system. */
export function recordOutcome(
  input: Omit<OutcomeSample, 'seq' | 'at'> & { at?: number }
): OutcomeSample {
  const sample: OutcomeSample = {
    ...input,
    seq: ++sequence,
    at: input.at ?? Date.now(),
  };
  samples.push(sample);
  // Keep the newest window; old behaviour should not anchor the model forever.
  if (samples.length > MAX_SAMPLES) samples = samples.slice(-MAX_SAMPLES);
  return sample;
}

export function getOutcomes(): readonly OutcomeSample[] {
  return samples;
}

export function resetLearning(): void {
  samples = [];
  sequence = 0;
}

/**
 * Serialises history for persistence. Learning that only lives in memory is
 * erased on every page reload and can never accumulate, which makes the whole
 * mechanism decorative — so the store is exportable/importable.
 */
export function exportLearning(): { version: 1; samples: OutcomeSample[]; sequence: number } {
  return { version: 1, samples: [...samples], sequence };
}

/**
 * Restores history from storage. Rejects anything that is not the expected shape
 * rather than trusting it: this is data from a previous build on disk.
 */
export function importLearning(payload: unknown): { restored: number; skipped: number } {
  if (!payload || typeof payload !== 'object') return { restored: 0, skipped: 0 };
  const data = payload as { version?: unknown; samples?: unknown; sequence?: unknown };
  if (data.version !== 1 || !Array.isArray(data.samples)) return { restored: 0, skipped: 0 };

  const valid: OutcomeSample[] = [];
  let skipped = 0;
  for (const entry of data.samples) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as OutcomeSample).seq === 'number' &&
      typeof (entry as OutcomeSample).provider === 'string' &&
      typeof (entry as OutcomeSample).converged === 'boolean' &&
      Array.isArray((entry as OutcomeSample).stuckRules)
    ) {
      valid.push(entry as OutcomeSample);
    } else {
      skipped += 1;
    }
  }

  samples = valid.slice(-MAX_SAMPLES);
  const highestSeq = samples.reduce((max, entry) => Math.max(max, entry.seq), 0);
  sequence = Math.max(
    highestSeq,
    typeof data.sequence === 'number' ? data.sequence : 0
  );
  return { restored: samples.length, skipped };
}

function ratio(hit: number, total: number): number {
  return total === 0 ? 0 : hit / total;
}

/** Most frequent value in a list, used to name the weakest provider. */
function weakestProvider(list: OutcomeSample[]): { provider: string; rate: number; total: number } | null {
  const byProvider = new Map<string, { bad: number; total: number }>();
  for (const sample of list) {
    if (sample.provider === 'local') continue; // no model to attribute
    const entry = byProvider.get(sample.provider) ?? { bad: 0, total: 0 };
    entry.total += 1;
    if (!sample.converged || sample.rejectedRewrites > 0) entry.bad += 1;
    byProvider.set(sample.provider, entry);
  }
  let worst: { provider: string; rate: number; total: number } | null = null;
  for (const [provider, entry] of byProvider) {
    if (entry.total < MIN_SAMPLES) continue;
    const rate = ratio(entry.bad, entry.total);
    if (!worst || rate > worst.rate) worst = { provider, rate, total: entry.total };
  }
  return worst;
}

/**
 * Derives the currently applicable rules from history.
 *
 * Pure function of the sample list: no timers, no randomness.
 */
export function deriveRules(list: readonly OutcomeSample[] = samples): EvolutionRule[] {
  const rules: EvolutionRule[] = [];
  const all = list.filter((sample) => sample.allowed);

  if (all.length === 0) return rules;

  // Recency window: rules describe current behaviour, not ancient history. Once
  // the agent improves, the rule that was compensating should stop applying —
  // otherwise a fixed weakness would be punished forever.
  const WINDOW = 12;
  const usable = all.slice(-WINDOW);

  // 1. Unstable provider: if one provider keeps failing to converge, try to
  //    reduce the work it has to do rather than pretending it will improve.
  const weak = weakestProvider(usable);
  if (weak && weak.rate >= 0.5) {
    rules.push({
      id: 'tighten-context-weak-provider',
      category: 'tighten_context',
      description: `Shrink the context budget for ${weak.provider}: it failed to converge in ${Math.round(
        weak.rate * 100
      )}% of runs.`,
      evidence: {
        support: Math.round(weak.rate * weak.total),
        total: weak.total,
        detail: `${weak.provider} did not converge or had rewrites rejected in ${Math.round(
          weak.rate * weak.total
        )} of ${weak.total} runs.`,
      },
      active: true,
      effect: { contextBudget: 3500, provider: weak.provider },
    });
  }

  // 2. Type files keep being needed: the workspace has shared types the request
  //    rarely names explicitly, so bias selection towards them.
  const typeNeeded = usable.filter((sample) => sample.stuckRules.length > 0);
  const typeish = typeNeeded.filter((sample) =>
    sample.stuckRules.some((rule) => /ts-2304|ts-2339|ts-2551|ts-7031/i.test(rule))
  );
  if (typeNeeded.length >= MIN_SAMPLES && ratio(typeish.length, typeNeeded.length) >= 0.5) {
    rules.push({
      id: 'prefer-type-files',
      category: 'include_types',
      description: 'Always include shared type files in context: unresolved-symbol issues dominate failures.',
      evidence: {
        support: typeish.length,
        total: typeNeeded.length,
        detail: `${typeish.length} of ${typeNeeded.length} runs with unresolved issues were symbol/type related.`,
      },
      active: true,
      effect: { alwaysIncludeTypes: true },
    });
  }

  // 3. Deterministic healer plateau: fixes keep being left for a model call.
  //    Raise the heal round ceiling so cheap deterministic fixes run first.
  const healable = usable.filter((sample) => sample.healedIssues > 0);
  const plateau = usable.filter((sample) => sample.remainingIssues > 0 && sample.repairRounds > 0);
  if (
    positive(usable).length >= MIN_SAMPLES &&
    ratio(plateau.length, usable.length) >= 0.4 &&
    healable.length > 0
  ) {
    rules.push({
      id: 'extend-heal-rounds',
      category: 'fix_heal',
      description: 'Allow an extra deterministic heal round before spending a model call.',
      evidence: {
        support: plateau.length,
        total: usable.length,
        detail: `${plateau.length} of ${usable.length} runs still had issues after healing and needed a model repair.`,
      },
      active: true,
      effect: { healRounds: 3 },
    });
  }

  // 4. Rewrites keep being rejected: the model's full-file rewrites are not
  //    paying off. Ask for the minimal change instead of a whole new file.
  const rewriteHeavy = usable.filter((sample) => sample.rejectedRewrites > 0);
  if (usable.length >= MIN_SAMPLES && ratio(rewriteHeavy.length, usable.length) >= 0.3) {
    rules.push({
      id: 'minimal-diff-repair',
      category: 'verify_repair',
      description: 'Instruct the model to make the smallest possible edit when repairing.',
      evidence: {
        support: rewriteHeavy.length,
        total: usable.length,
        detail: `${rewriteHeavy.length} of ${usable.length} runs had at least one rejected rewrite.`,
      },
      active: true,
      effect: { minimalRepair: true },
    });
  }

  // 5. Rules the fixer demonstrably cannot repair: tell the model about them up
  //    front so it does not reproduce them.
  const stuckCounts = new Map<string, number>();
  for (const sample of usable) {
    for (const rule of sample.stuckRules) {
      stuckCounts.set(rule, (stuckCounts.get(rule) ?? 0) + 1);
    }
  }
  const worstRule = [...stuckCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (worstRule && worstRule[1] >= MIN_SAMPLES && ratio(worstRule[1], usable.length) >= 0.3) {
    rules.push({
      id: `preempt-${worstRule[0]}`,
      category: 'avoid_rules',
      description: `Warn the model about \`${worstRule[0]}\`: it survives repair most often.`,
      evidence: {
        support: worstRule[1],
        total: usable.length,
        detail: `\`${worstRule[0]}\` remained after repair in ${worstRule[1]} of ${usable.length} runs.`,
      },
      active: true,
      effect: { avoidRule: worstRule[0] },
    });
  }

  // Never apply more than the cap, and prefer the strongest evidence.
  return rules
    .sort((a, b) => ratio(b.evidence.support, b.evidence.total) - ratio(a.evidence.support, a.evidence.total))
    .slice(0, MAX_ACTIVE_RULES);
}

function positive(list: OutcomeSample[]): OutcomeSample[] {
  return list.filter((sample) => sample.converged);
}

/** Aggregate accuracy, used to report whether the agent is actually improving. */
export function accuracyReport(list: readonly OutcomeSample[] = samples): {
  total: number;
  converged: number;
  rate: number;
  recentRate: number;
  trend: 'improving' | 'declining' | 'stable' | 'insufficient-data';
  byProvider: Array<{ provider: string; total: number; rate: number }>;
} {
  const usable = list.filter((sample) => sample.allowed);
  if (usable.length === 0) {
    return { total: 0, converged: 0, rate: 0, recentRate: 0, trend: 'insufficient-data', byProvider: [] };
  }
  const converged = usable.filter((sample) => sample.converged).length;
  const half = Math.floor(usable.length / 2);
  const older = usable.slice(0, half);
  const newer = usable.slice(half);
  const olderRate = ratio(older.filter((s) => s.converged).length, older.length);
  const newerRate = ratio(newer.filter((s) => s.converged).length, newer.length);

  let trend: 'improving' | 'declining' | 'stable' | 'insufficient-data' = 'stable';
  if (usable.length < MIN_SAMPLES * 2) trend = 'insufficient-data';
  else if (newerRate - olderRate > 0.1) trend = 'improving';
  else if (olderRate - newerRate > 0.1) trend = 'declining';

  const byProviderMap = new Map<string, { total: number; converged: number }>();
  for (const sample of usable) {
    const entry = byProviderMap.get(sample.provider) ?? { total: 0, converged: 0 };
    entry.total += 1;
    if (sample.converged) entry.converged += 1;
    byProviderMap.set(sample.provider, entry);
  }

  return {
    total: usable.length,
    converged,
    rate: ratio(converged, usable.length),
    recentRate: newerRate,
    trend,
    byProvider: [...byProviderMap.entries()].map(([provider, entry]) => ({
      provider,
      total: entry.total,
      rate: ratio(entry.converged, entry.total),
    })),
  };
}

/** Renders active rules as a system-prompt addendum. Empty when none apply. */
export function renderGuidance(rules: readonly EvolutionRule[]): string {
  const active = rules.filter((rule) => rule.active);
  if (active.length === 0) return '';
  const lines = [
    'LEARNED BEHAVIOUR (derived from outcomes on this workspace; follow unless it conflicts with the rules above):',
  ];
  for (const rule of active) {
    lines.push(`- ${rule.description}`);
  }
  return lines.join('\n');
}
