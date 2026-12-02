import { analyzeCode, type DiagnosticIssue } from './analyzer.js';
import { astAutoFix } from './astTransformer.js';
import type { GeneratedFile } from './types.js';

export interface HealRound {
  round: number;
  changes: string[];
  remainingFixable: number;
}

export interface HealResult {
  files: GeneratedFile[];
  rounds: HealRound[];
  /** Issues that were fixable before healing and are gone afterwards (verified). */
  fixedCount: number;
  /** Fixable issues still present after the last round. */
  remaining: DiagnosticIssue[];
  /** True when healing actually ran and re-analysis confirmed the fix. */
  verified: boolean;
  steps: string[];
}

const HEALABLE_LANGUAGES = new Set([
  'typescript',
  'ts',
  'tsx',
  'javascript',
  'js',
  'jsx',
  'python',
  'py',
]);

/** Default deterministic passes. A learned rule may raise this, never past the ceiling. */
const MAX_ROUNDS = 3;
const MAX_ROUNDS_CEILING = 6;

function fixableOf(file: GeneratedFile): DiagnosticIssue[] {
  return analyzeCode(file.content, file.language, { filename: file.filename }).issues.filter(
    (issue) => issue.fixable
  );
}

/** Runs the AST auto-fixer across languages and returns whether anything moved. */
function applyFixes(code: string, language: string): { code: string; changes: string[] } {
  if (['python', 'py'].includes(language)) {
    return applyPythonFixes(code);
  }
  return astAutoFix(code);
}

/**
 * Python has no transformer in this codebase, so the same two rules the analyzer
 * marks fixable are repaired directly: mutable defaults and `== None` -> `is None`.
 */
function applyPythonFixes(code: string): { code: string; changes: string[] } {
  const changes: string[] = [];
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];

  for (const raw of lines) {
    const mutable = raw.match(/^(\s*def\s+\w+\()([^)]*?)(\)(?:.*):?)$/);
    if (mutable && /=\s*(\[\]|\{\})/.test(mutable[2])) {
      const params = mutable[2]
        .split(',')
        .map((param) => {
          const match = param.match(/^(\s*)(\w+)\s*=\s*(\[\]|\{\})(\s*)$/);
          if (!match) return param;
          changes.push(`Replaced mutable default \`${match[2]}=${match[3]}\` with None`);
          return `${match[1]}${match[2]}=None${match[4]}`;
        })
        .join(',');
      out.push(`${mutable[1]}${params}${mutable[3]}`);
      continue;
    }

    let next = raw;
    if (/==\s*None\b/.test(next) && !/#/.test(next.split('==')[0] ?? '')) {
      next = next.replace(/==\s*None\b/g, 'is None');
    }
    if (/!=\s*None\b/.test(next)) {
      next = next.replace(/!=\s*None\b/g, 'is not None');
    }
    if (next !== raw) changes.push('Used identity checks (`is None` / `is not None`)');
    out.push(next);
  }

  return { code: out.join('\n'), changes: [...new Set(changes)] };
}

/** Issues the deterministic fixers know how to repair, by rule id. */
const KNOWN_FIXABLE = new Set([
  'no-var',
  'eqeqeq',
  'off-by-one-bounds',
  'require-await-fetch',
  'no-inner-html',
  'no-mutable-default',
  'is-none',
]);

/**
 * Compares an original buffer with what the provider (or the local engine
 * pre-pass) already changed, so fixes performed *upstream* of this loop are
 * still verified and counted instead of being reported as zero.
 */
function verifyUpstreamFixes(
  original: string | undefined,
  file: GeneratedFile
): { fixedCount: number; verified: boolean; detail: string } | null {
  if (!original || original === file.content) return null;
  const language = file.language.toLowerCase();
  const count = (code: string) =>
    analyzeCode(code, language, { filename: file.filename }).issues.filter(
      (issue) => issue.fixable && KNOWN_FIXABLE.has(issue.rule)
    ).length;
  const before = count(original);
  const after = count(file.content);
  const fixedCount = Math.max(0, before - after);
  return {
    fixedCount,
    verified: fixedCount > 0 && after < before,
    detail:
      fixedCount > 0
        ? `Provider pre-pass fixed ${fixedCount} issue(s) upstream; confirmed by re-analysis (${before} -> ${after})`
        : `Provider changed the code but re-analysis found no reduction in fixable issues (${before} -> ${after})`,
  };
}

/**
 * Self-heal loop that *verifies* its work: it only reports a fix when a
 * subsequent analysis pass confirms the fixable issue is gone. A change that no
 * analyzer can verify is reported as unverified rather than silently counted.
 *
 * `originalFiles` lets the loop account for fixes already applied by the local
 * engine's pre-pass, which would otherwise look like "nothing to do".
 */
export function healGeneratedFiles(
  input: GeneratedFile[],
  options: {
    mode?: string;
    enabled?: boolean;
    originalFiles?: Array<{ filename: string; content: string }>;
    /** Learned adaptation: more cheap deterministic passes before a model call. */
    healRounds?: number;
  } = {}
): HealResult {
  const files = input.map((file) => ({ ...file }));
  const steps: string[] = [];
  const rounds: HealRound[] = [];
  let fixedCount = 0;
  let verified = false;
  // Clamped: a learned value can raise the budget but never remove the ceiling.
  const maxRounds = Math.min(
    MAX_ROUNDS_CEILING,
    Math.max(1, Math.floor(options.healRounds ?? MAX_ROUNDS))
  );

  if (options.enabled === false) {
    return { files, rounds, fixedCount, remaining: [], verified: false, steps };
  }

  const originals = options.originalFiles ?? [];
  const originalByFilename = new Map(originals.map((file) => [file.filename, file.content]));

  for (const [index, file] of files.entries()) {
    const language = file.language.toLowerCase();
    if (!HEALABLE_LANGUAGES.has(language)) continue;

    // Account for fixes the provider/local engine already applied before healing.
    // Generators may rename the file (app.js -> main.js), so fall back to the
    // positional match when the filename differs.
    const originalCode =
      originalByFilename.get(file.filename) ?? (originals.length === 1 ? originals[0].content : originals[index]?.content);
    const upstream = verifyUpstreamFixes(originalCode, file);
    if (upstream) {
      steps.push(`Self-Heal (${file.filename}): ${upstream.detail}`);
      if (upstream.verified) {
        fixedCount += upstream.fixedCount;
        verified = true;
      }
    }

    let before = fixableOf(file);
    if (before.length === 0) continue;

    const initialCount = before.length;
    let stopped = 0;

    for (let round = 1; round <= maxRounds && before.length > 0; round++) {
      const applied = applyFixes(file.content, language);
      if (applied.changes.length === 0) break;

      const previousContent = file.content;
      file.content = applied.code;
      const after = fixableOf(file);

      // Verification: a fix only counts when the fixable-issue count strictly drops.
      const progress = after.length < before.length;
      if (!progress) {
        // The transformer reported changes but re-analysis sees no improvement.
        // Keep the original text rather than shipping an unverified rewrite.
        file.content = previousContent;
        steps.push(
          `Self-Heal (${file.filename}) round ${round}: reverted ${applied.changes.length} unverifiable change(s); ` +
            `${before.length} fixable issue(s) still need a model fix`
        );
        stopped = round;
        break;
      }

      rounds.push({ round, changes: applied.changes, remainingFixable: after.length });
      steps.push(
        `Self-Heal (${file.filename}) round ${round}: ${applied.changes.join('; ')} -> ` +
          `${before.length - after.length} verified fix(es), ${after.length} remaining`
      );
      fixedCount += before.length - after.length;
      verified = true;
      before = after;
      stopped = round;
    }

    const remaining = fixableOf(file);
    if (remaining.length > 0) {
      steps.push(
        `Self-Heal (${file.filename}): ${remaining.length} fixable issue(s) still require a model or manual change (rounds: ${stopped})`
      );
    }
    // Unresolved issues are surfaced by `analysis` on the response; keep the log honest.
    void initialCount;
  }

  const remaining = files.flatMap((file) =>
    HEALABLE_LANGUAGES.has(file.language.toLowerCase()) ? fixableOf(file) : []
  );

  if (rounds.length === 0 && fixedCount === 0 && files.length > 0) {
    steps.push('Self-Heal: no fixable issues detected; code left unchanged.');
  }

  return { files, rounds, fixedCount, remaining, verified, steps };
}
