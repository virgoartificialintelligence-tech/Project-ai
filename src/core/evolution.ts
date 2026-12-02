/**
 * Self-evolution: turn outcome history into a small, inspectable set of behaviour
 * rules that change how future runs are executed — and then keep only the ones
 * that measurably help.
 *
 * This is deliberately *not* model fine-tuning. The system observes what actually
 * happened on real runs (which fixes a rewrite never landed, which provider kept
 * failing to converge, what context hit the budget), distils that into a handful
 * of rules, and applies them to the next run.
 *
 * The loop is closed empirically rather than by assertion:
 *
 *   observe → derive rule → apply it → compare outcomes with vs without it
 *      ↑                                            ↓
 *      └────────── keep / retire / revert ←──────────┘
 *
 * Every rule therefore carries its own trial record: how many runs it was
 * applied to, how many of those succeeded, how many runs without it succeeded,
 * and a verdict. A rule that never pays off is retired automatically; a rule
 * whose application coincides with a *worse* outcome rate than abstaining from
 * it is reverted and re-derived only if fresh evidence arrives. Nothing is
 * applied without enough samples, and every decision is inspectable.
 *
 * Design constraints that make this safe:
 *  - Deterministic: the same history always yields the same rules.
 *  - Bounded: at most one rule per category, a hard cap overall, and a bounded
 *    number of retired generations.
 *  - Evidence-gated: a category needs MIN_SAMPLES observations before it may
 *    change behaviour; below that the system keeps gathering data.
 *  - Reversible: `resetLearning()` discards everything; retired/reverted rules
 *    come back on their own if the underlying weakness genuinely returns.
 *  - Honest: a rule that stops holding, or never helps, is dropped and said so
 *    in the report. No claim of improvement is made without a measured delta.
 */

export type RuleCategory =
  | 'version'
  | 'include_types'
  | 'tighten_context'
  | 'fix_heal'
  | 'verify_repair'
  | 'avoid_rules';

/** Which slice of the run a rule is judged on. */
export type RuleDomain = 'convergence' | 'repair_efficiency';

/**
 * Empirical verdict for a rule that has been applied to real runs.
 *  - `trial`: applied, but too few runs to judge yet.
 *  - `kept`: applied and measurably not worse than abstaining.
 *  - `reverted`: applied and measurably worse than abstaining; suppressed.
 *  - `retired`: applied for long enough with no benefit; stopped.
 */
export type RuleVerdict = 'trial' | 'kept' | 'reverted' | 'retired';

export interface RuleTrial {
  /** Runs this rule was applied to. */
  applied: number;
  /** Of those, how many met the rule's success criterion. */
  succeeded: number;
  /** Comparable runs where this rule did *not* apply. */
  baseline: number;
  /** Of those baselines, how many met the same criterion. */
  baselineSucceeded: number;
  verdict: RuleVerdict;
  /** applied-success-rate minus baseline-success-rate. Null until judgeable. */
  delta: number | null;
  /**
   * Timestamp of the latest outcome that informed the verdict. Derived from
   * the history itself — never the wall clock — so the same history always
   * yields the same trial record.
   */
  judgedAt: number;
}

export interface EvolutionRule {
  id: string;
  category: RuleCategory;
  /** One-line statement of the behaviour change. */
  description: string;
  /** Samples that produced it, and what they showed. */
  evidence: { support: number; total: number; detail: string };
  /** Applied to the next run; false when retired or reverted. */
  active: boolean;
  /** How the pipeline consumes it. */
  effect: Record<string, number | boolean | string>;
  /** Which outcome the rule is supposed to improve. */
  domain?: RuleDomain;
  /** Outcomes observed while the rule was live. */
  trial?: RuleTrial;
}

/**
 * What a single run taught us. `applied` is the set of rules that actually
 * changed this run's execution, so outcomes can be attributed after the fact.
 */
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
  /** Ids of the learned rules that shaped this run. */
  appliedRules?: string[];
}

const MAX_SAMPLES = 200;
const MIN_SAMPLES = 5;
const MAX_ACTIVE_RULES = 4;
/**
 * Recency window: rules describe current behaviour, not ancient history. Once
 * the agent improves, the rule that was compensating should stop applying —
 * otherwise a fixed weakness would be punished forever.
 */
const WINDOW = 12;
/** Newest suppressed rules remembered, so the report can explain each decision. */
const MAX_PARKED = 12;
/** Runs needed on each side before a rule is judged on its outcomes. */
const MIN_TRIAL_RUNS = 4;
/** A rule must beat abstaining by this much before it is declared beneficial. */
const MIN_DELTA = 0.05;

let samples: OutcomeSample[] = [];
let sequence = 0;
/** Ids of rules that were retired or reverted, with why. */
let parked: ParkedRule[] = [];

export interface ParkedRule {
  id: string;
  verdict: 'retired' | 'reverted';
  delta: number | null;
  reason: string;
  at: number;
  /**
   * Manual park: never revived until a reset. Automatic suppression is not
   * stored — it is recomputed from evidence every run, so a rule comes back
   * exactly when the history says it now helps.
   */
  permanent: boolean;
}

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

export function getParked(): readonly ParkedRule[] {
  return parked;
}

export function resetLearning(): void {
  samples = [];
  sequence = 0;
  parked = [];
}

/**
 * Serialises history for persistence. Learning that only lives in memory is
 * erased on every page reload and can never accumulate, which makes the whole
 * mechanism decorative — so the store is exportable/importable.
 */
export function exportLearning(): {
  version: 2;
  samples: OutcomeSample[];
  sequence: number;
  parked: ParkedRule[];
} {
  return { version: 2, samples: [...samples], sequence, parked: [...parked] };
}

/**
 * Restores history from storage. Rejects anything that is not the expected shape
 * rather than trusting it: this is data from a previous build on disk.
 *
 * Version 1 payloads (written before rule trials existed) are still accepted, so
 * upgrading does not erase what the agent had already learned.
 */
export function importLearning(payload: unknown): { restored: number; skipped: number } {
  if (!payload || typeof payload !== 'object') return { restored: 0, skipped: 0 };
  const data = payload as {
    version?: unknown;
    samples?: unknown;
    sequence?: unknown;
    parked?: unknown;
  };
  if ((data.version !== 1 && data.version !== 2) || !Array.isArray(data.samples)) {
    return { restored: 0, skipped: 0 };
  }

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
  sequence = Math.max(highestSeq, typeof data.sequence === 'number' ? data.sequence : 0);

  parked = [];
  if (Array.isArray(data.parked)) {
    for (const entry of data.parked) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as ParkedRule).id === 'string' &&
        ((entry as ParkedRule).verdict === 'retired' || (entry as ParkedRule).verdict === 'reverted')
      ) {
        parked.push(entry as ParkedRule);
      }
    }
    parked = parked.slice(-MAX_PARKED);
  }

  return { restored: samples.length, skipped };
}

function ratio(hit: number, total: number): number {
  return total === 0 ? 0 : hit / total;
}

/**
 * Timestamp of the most recent outcome in `list`, or 0 when there is none.
 * Deriving report timestamps from the history (instead of `Date.now()`) is
 * what makes `judgeRule`/`deriveRules` pure functions of their input: two
 * calls over the same history produce byte-identical results.
 */
function latestAt(list: readonly OutcomeSample[]): number {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const at = list[i]?.at;
    if (typeof at === 'number') return at;
  }
  return 0;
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
 * Did this run satisfy the goal a rule in `domain` is trying to improve?
 *
 * Convergence is the honest default: did the pipeline end with verified code.
 * Repair efficiency asks the narrower question of whether model repair calls
 * were actually needed, since a rule can remove wasted model calls without
 * changing the final verdict.
 */
function successIn(sample: OutcomeSample, domain: RuleDomain): boolean {
  if (!sample.converged) return false;
  if (domain === 'repair_efficiency') return sample.repairRounds === 0 || sample.modelCalls <= 1;
  return sample.verification === 'passed' || sample.remainingIssues === 0;
}

/**
 * Measures what happened on runs where a rule was applied versus runs where it
 * was not. Pure function of the history — the verdict is reproducible.
 */
export function judgeRule(
  id: string,
  list: readonly OutcomeSample[] = samples,
  domain: RuleDomain = 'convergence'
): RuleTrial {
  let applied = 0;
  let succeeded = 0;
  let baseline = 0;
  let baselineSucceeded = 0;

  for (const sample of list) {
    if (!sample.allowed) continue;
    const used = sample.appliedRules ?? [];
    const hit = successIn(sample, domain);
    if (used.includes(id)) {
      applied += 1;
      if (hit) succeeded += 1;
    } else {
      baseline += 1;
      if (hit) baselineSucceeded += 1;
    }
  }

  const appliedRate = ratio(succeeded, applied);
  const baselineRate = ratio(baselineSucceeded, baseline);
  const delta = applied >= MIN_TRIAL_RUNS && baseline >= MIN_TRIAL_RUNS ? appliedRate - baselineRate : null;

  let verdict: RuleVerdict = 'trial';
  if (delta !== null) {
    // Only a measured gain may be called a success. "Not worse" is not evidence
    // that the rule is doing anything, and claiming otherwise would be the exact
    // dishonesty this system is supposed to avoid.
    if (delta >= MIN_DELTA) verdict = 'kept';
    else if (delta <= -MIN_DELTA) verdict = 'reverted';
    else if (applied >= MIN_TRIAL_RUNS * 2) verdict = 'retired';
  }

  return { applied, succeeded, baseline, baselineSucceeded, verdict, delta, judgedAt: latestAt(list) };
}

function verdictReason(trial: RuleTrial): string {
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  if (trial.verdict === 'reverted') {
    return `Applied to ${trial.applied} runs: ${pct(
      ratio(trial.succeeded, trial.applied)
    )} succeeded versus ${pct(ratio(trial.baselineSucceeded, trial.baseline))} without it — worse, so it was reverted.`;
  }
  if (trial.verdict === 'retired') {
    return `Applied to ${trial.applied} runs with no measurable gain over abstaining (${pct(
      ratio(trial.succeeded, trial.applied)
    )} vs ${pct(ratio(trial.baselineSucceeded, trial.baseline))}); retired so it stops costing anything.`;
  }
  if (trial.verdict === 'kept') {
    return `Applied to ${trial.applied} runs and held up: ${pct(
      ratio(trial.succeeded, trial.applied)
    )} succeeded versus ${pct(ratio(trial.baselineSucceeded, trial.baseline))} without it.`;
  }
  return `On trial: ${trial.applied} run(s) so far — needs ${MIN_TRIAL_RUNS} on each side before it is judged.`;
}

/**
 * Derives the currently applicable rules from history, judged against how they
 * actually performed.
 *
 * Pure function of the sample list: no timers, no randomness. Report
 * timestamps (`judgedAt`, parked `at`) are taken from the samples themselves,
 * so the same history always yields byte-identical rules.
 */
export function deriveRules(list: readonly OutcomeSample[] = samples): EvolutionRule[] {
  const all = list.filter((sample) => sample.allowed);
  if (all.length === 0) return [];

  const usable = all.slice(-WINDOW);
  const candidates: EvolutionRule[] = [];

  // 1. Unstable provider: if one provider keeps failing to converge, try to
  //    reduce the work it has to do rather than pretending it will improve.
  const weak = weakestProvider(usable);
  if (weak && weak.rate >= 0.5) {
    candidates.push({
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
      domain: 'convergence',
    });
  }

  // 2. Type files keep being needed: the workspace has shared types the request
  //    rarely names explicitly, so bias selection towards them.
  const typeNeeded = usable.filter((sample) => sample.stuckRules.length > 0);
  const typeish = typeNeeded.filter((sample) =>
    sample.stuckRules.some((rule) => /ts-2304|ts-2339|ts-2551|ts-7031/i.test(rule))
  );
  if (typeNeeded.length >= MIN_SAMPLES && ratio(typeish.length, typeNeeded.length) >= 0.5) {
    candidates.push({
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
      domain: 'convergence',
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
    candidates.push({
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
      domain: 'repair_efficiency',
    });
  }

  // 4. Rewrites keep being rejected: the model's full-file rewrites are not
  //    paying off. Ask for the minimal change instead of a whole new file.
  const rewriteHeavy = usable.filter((sample) => sample.rejectedRewrites > 0);
  if (usable.length >= MIN_SAMPLES && ratio(rewriteHeavy.length, usable.length) >= 0.3) {
    candidates.push({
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
      domain: 'repair_efficiency',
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
  const worstRule = [...stuckCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (worstRule && worstRule[1] >= MIN_SAMPLES && ratio(worstRule[1], usable.length) >= 0.3) {
    candidates.push({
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
      domain: 'convergence',
    });
  }

  // Judge every candidate on what actually happened while it was live. Judging
  // uses the *full* history, not just the recency window: the earlier samples are
  // the control group (runs before the rule ever applied), and throwing them away
  // would leave nothing to compare against once a rule is always on.
  //
  // This runs *before* candidates are filtered by the cap, so a rule's verdict
  // never depends on where the cap happened to put it.
  const judged = candidates.map((rule) => {
    const trial = judgeRule(rule.id, all, rule.domain ?? 'convergence');
    const lost = trial.verdict === 'reverted' || trial.verdict === 'retired';
    const manualPark = parked.find((entry) => entry.id === rule.id && entry.permanent);

    // Suppression is recomputed from evidence on every derivation rather than
    // latched. That makes revival self-correcting: as soon as enough runs taken
    // *without* the rule show it would now help (delta >= MIN_DELTA), it comes
    // back with no timer, no retry counter and no way to oscillate — the same
    // history always produces the same answer. A manual park overrides all of it.
    const active = !manualPark && !lost;
    return { ...rule, trial, active };
  });

  // Record why a behaviour disappeared, so the report can explain it. Automatic
  // entries are downstream of the verdict and carry no state of their own: delete
  // them the moment the rule is live again, and refresh them otherwise.
  // The timestamp comes from the history, not the wall clock, so repeated
  // derivations over the same samples leave `parked` untouched.
  const now = latestAt(all);
  for (const rule of judged) {
    if (!rule.trial) continue;
    const existing = parked.find((entry) => entry.id === rule.id);

    if (rule.active) {
      if (existing && !existing.permanent) {
        parked = parked.filter((item) => item.id !== rule.id);
      }
      continue;
    }
    if (existing?.permanent) continue; // manual parks keep their own explanation

    const verdict: 'retired' | 'reverted' = rule.trial.verdict === 'reverted' ? 'reverted' : 'retired';
    const unchanged = existing && existing.verdict === verdict && existing.delta === rule.trial.delta;
    const entry: ParkedRule = {
      id: rule.id,
      verdict,
      delta: rule.trial.delta,
      reason: verdictReason(rule.trial),
      // Keep the original timestamp when nothing changed, so repeated
      // derivations do not make an old decision look freshly made.
      at: unchanged ? existing!.at : now,
      permanent: false,
    };
    parked = parked.filter((item) => item.id !== rule.id).concat(entry).slice(-MAX_PARKED);
  }

  // Never apply more than the cap. Live rules outrank retired ones (which are
  // kept in the list only so the report can explain why they stopped), and
  // within each group the strongest evidence wins.
  return judged
    .sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      const byEvidence =
        ratio(b.evidence.support, b.evidence.total) - ratio(a.evidence.support, a.evidence.total);
      // Explicit tie-breaker: ordering must not depend on sort stability.
      return byEvidence || a.id.localeCompare(b.id);
    })
    .slice(0, MAX_ACTIVE_RULES);
}

function positive(list: OutcomeSample[]): OutcomeSample[] {
  return list.filter((sample) => sample.converged);
}

/**
 * Aggregate accuracy, used to report whether the agent is actually improving.
 * `adaptedRate` is the convergence rate on runs that a learned rule shaped, and
 * `baselineRate` the rate on runs before any rule applied — the honest
 * before/after comparison, empty until both sides have data.
 */
export function accuracyReport(list: readonly OutcomeSample[] = samples): {
  total: number;
  converged: number;
  rate: number;
  recentRate: number;
  trend: 'improving' | 'declining' | 'stable' | 'insufficient-data';
  adaptedRate: number | null;
  baselineRate: number | null;
  byProvider: Array<{ provider: string; total: number; rate: number }>;
} {
  const usable = list.filter((sample) => sample.allowed);
  if (usable.length === 0) {
    return {
      total: 0,
      converged: 0,
      rate: 0,
      recentRate: 0,
      trend: 'insufficient-data',
      adaptedRate: null,
      baselineRate: null,
      byProvider: [],
    };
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

  const adapted = usable.filter((sample) => (sample.appliedRules ?? []).length > 0);
  const plain = usable.filter((sample) => (sample.appliedRules ?? []).length === 0);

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
    adaptedRate: adapted.length === 0 ? null : ratio(adapted.filter((s) => s.converged).length, adapted.length),
    baselineRate: plain.length === 0 ? null : ratio(plain.filter((s) => s.converged).length, plain.length),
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
