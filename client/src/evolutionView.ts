/**
 * Human-readable summaries of what the agent learned.
 *
 * These live outside the component so the awkward part — deciding whether the
 * measured before/after is honest enough to show — can be tested directly. The
 * rule is simple: never state an improvement that was not measured on both
 * sides. An unmeasured agent says "gathering evidence", not "+20%".
 */

export interface EvolutionView {
  rules: Array<{
    id: string;
    description: string;
    evidence: { support: number; total: number; detail: string };
    active: boolean;
    trial?: {
      applied: number;
      succeeded: number;
      baseline: number;
      baselineSucceeded: number;
      verdict: string;
      delta: number | null;
    };
  }>;
  applied: string[];
  sampleCount: number;
  accuracy: {
    rate: number;
    trend: string;
    adaptedRate?: number | null;
    baselineRate?: number | null;
  };
  reverted?: Array<{ id: string; verdict: string; delta: number | null; reason: string }>;
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

/** Headline for the badge, e.g. "Adapted 1 behaviour from 9 past runs · measured 80% vs 60% without (+20 pts)". */
export function evolutionHeadline(evolution: EvolutionView): string {
  const count = evolution.applied.length;
  const runs = evolution.sampleCount;
  const parts = [
    `Adapted ${count} behaviour${count === 1 ? '' : 's'} from ${runs} past run${runs === 1 ? '' : 's'}`,
  ];

  // Only claim a result when both sides were measured. A null here means the
  // agent has never run without the adaptation, so any number would be invented.
  const { adaptedRate, baselineRate } = evolution.accuracy;
  if (adaptedRate != null && baselineRate != null) {
    const delta = adaptedRate - baselineRate;
    const sign = delta > 0 ? '+' : '';
    parts.push(
      `measured ${pct(adaptedRate)} vs ${pct(baselineRate)} without (${sign}${Math.round(delta * 100)} pts)`
    );
  } else if (evolution.accuracy.trend === 'insufficient-data') {
    parts.push('gathering evidence');
  }

  if (evolution.accuracy.trend === 'improving') parts.push('improving');
  else if (evolution.accuracy.trend === 'declining') parts.push('declining');

  return parts.join(' · ');
}

/** Per-rule evidence, used as the badge tooltip. Includes the measured verdict. */
export function describeRules(evolution: EvolutionView): string {
  return evolution.rules
    .filter((rule) => rule.active)
    .map((rule) => {
      const trial = rule.trial;
      const verdict = trial
        ? ` [${trial.verdict}: ${trial.succeeded}/${trial.applied} with it vs ${trial.baselineSucceeded}/${trial.baseline} without]`
        : '';
      return `${rule.description} (${rule.evidence.detail})${verdict}`;
    })
    .join('\n');
}

/** Why adaptations were withdrawn, or null when none were. */
export function withdrawalNotice(evolution: EvolutionView): string | null {
  const count = evolution.reverted?.length ?? 0;
  if (count === 0) return null;
  return `Withdrew ${count} adaptation${count === 1 ? '' : 's'} that did not pay off`;
}
