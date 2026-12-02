import { analyzeCode, type CodeAnalysis, type DiagnosticIssue } from './analyzer.js';
import { healGeneratedFiles, type HealResult } from './healer.js';
import { verifyGeneratedOutput, type VerificationResult } from './verifier.js';
import type { GeneratedFile, TaskMode, ConversationTurn } from './types.js';
import type { ProviderCallResult } from './providers.js';

/**
 * Agentic repair loop.
 *
 * A single model call plus a static heal pass plateaus: anything the deterministic
 * fixers cannot handle (a wrong algorithm, a missing import, a misunderstood
 * requirement) survives to the user. This loop closes that gap by feeding concrete
 * diagnostics back to the model and re-verifying — the same way a developer works.
 *
 * It is bounded and honest: every round is recorded, and the result reports how
 * many rounds actually reduced problems and what is still wrong at the end.
 */

export interface RepairRound {
  round: number;
  /** Issues before this round's repair attempt. */
  issuesBefore: number;
  /** Issues after. */
  issuesAfter: number;
  /** Verified fixes applied by the deterministic healer in this round. */
  verifiedFixes: number;
  verification: VerificationResult['status'];
  /** Human-readable summary of what the model was asked to fix. */
  action: string;
  accepted: boolean;
  modelUsed?: string;
}

export interface RepairResult {
  files: GeneratedFile[];
  rounds: RepairRound[];
  heal: HealResult;
  verification: VerificationResult;
  /** True when the last round left no blocking problems. */
  converged: boolean;
  steps: string[];
  /** Total model calls made, including the initial one (which the caller made). */
  repairCalls: number;
}

/** Issue priority: errors first, then warnings, then hints. */
function severityWeight(issue: DiagnosticIssue): number {
  return issue.severity === 'error' ? 0 : issue.severity === 'warning' ? 1 : 2;
}

function blockingIssues(issues: DiagnosticIssue[]): DiagnosticIssue[] {
  return issues.filter((issue) => issue.severity === 'error');
}

/**
 * Semantic TypeScript codes report symbols that are not defined. A model rewrite
 * cannot invent a missing dependency, and asking it to try burns a call and
 * usually makes the file worse. These are reported, not "repaired".
 */
const UNREPAIRABLE_SEMANTIC = new Set([
  'ts-2304', // cannot find name
  'ts-2792', // cannot find module (type side)
  'ts-2307', // cannot find module or its type declarations
]);

function repairable(issue: DiagnosticIssue): boolean {
  // Semantic "cannot find name/module" errors survive any model rewrite: the symbol
  // simply is not in the file. They are surfaced to the user, not "repaired".
  if (UNREPAIRABLE_SEMANTIC.has(issue.rule)) return false;
  return issue.severity === 'error' || issue.severity === 'warning';
}

function formatDiagnostics(issues: DiagnosticIssue[]): string {
  const sorted = [...issues].sort((a, b) => severityWeight(a) - severityWeight(b));
  return sorted
    .slice(0, 12)
    .map((issue) => `- line ${issue.line}: [${issue.severity}/${issue.rule}] ${issue.message}`)
    .join('\n');
}

/**
 * Builds the repair prompt. Deliberately concrete: it names the file, the lines,
 * and the rule, because vague feedback produces vague fixes.
 */
export function buildRepairPrompt(params: {
  filename: string;
  language: string;
  code: string;
  issues: DiagnosticIssue[];
  verification: VerificationResult;
  mode: TaskMode;
  attempt: number;
  originalPrompt: string;
  minimalRepair?: boolean;
  avoidRules?: string[];
}): string {
  const failedChecks = params.verification.checks.filter(
    (check) => check.status === 'failed' || check.status === 'warned'
  );
  const sections = [
    `The code you produced for this request still has problems. Fix them precisely and return the complete corrected file.`,
    ``,
    `Original request: ${params.originalPrompt}`,
    ``,
    `File: ${params.filename} (${params.language})`,
    ``,
    `Problems found by static analysis (attempt ${params.attempt}):`,
    formatDiagnostics(params.issues),
  ];

  if (failedChecks.length > 0) {
    sections.push('', 'Failed verification checks:');
    for (const check of failedChecks) sections.push(`- ${check.name}: ${check.detail}`);
  }

  sections.push(
    '',
    'Rules:',
    '- Return only the corrected code for this file, no commentary.',
    '- Preserve the public API (exported names and signatures) unless a problem requires changing it.',
    '- Do not introduce new dependencies.',
    ...(params.minimalRepair
      ? [
          '- Make the SMALLEST edit that fixes the listed problems. Keep every other line byte-identical.',
        ]
      : []),
    ...(params.avoidRules && params.avoidRules.length > 0
      ? [`- Do not reintroduce these problems: ${params.avoidRules.join(', ')}.`]
      : []),
    '',
    'Current code:',
    '```' + params.language,
    params.code,
    '```'
  );

  return sections.join('\n');
}

/** Recounts issues after a change, so progress is measured rather than assumed. */
function analyzeFile(file: GeneratedFile, projectFiles: GeneratedFile[]): CodeAnalysis {
  return analyzeCode(file.content, file.language, {
    filename: file.filename,
    projectFiles,
  });
}

export interface RepairOptions {
  mode: TaskMode;
  originalPrompt: string;
  language: string;
  projectFiles: GeneratedFile[];
  /** Caller performs the model call; keeps this module provider-agnostic. */
  callModel: (prompt: string, history: ConversationTurn[]) => Promise<ProviderCallResult>;
  maxRounds?: number;
  /** Disable for report modes, where there is no code to repair. */
  enabled?: boolean;
  /** Analysis of the starting files, to avoid recomputing. */
  initialAnalysis?: CodeAnalysis;
  /** Learned: extra deterministic heal rounds before spending a model call. */
  healRounds?: number;
  /** Learned: ask for the smallest possible edit instead of a full rewrite. */
  minimalRepair?: boolean;
  /** Learned: rules the fixer cannot repair, to warn the model about. */
  avoidRules?: string[];
}

/**
 * Iteratively repairs generated code until it verifies, or the budget runs out.
 *
 * Accepts a repair only when it strictly reduces the problem count, so an
 * oscillating model cannot make things worse. Unaccepted edits are discarded.
 */
export async function repairGeneratedCode(
  inputFiles: GeneratedFile[],
  options: RepairOptions
): Promise<RepairResult> {
  const maxRounds = Math.min(Math.max(options.maxRounds ?? 2, 0), 3);
  const files = inputFiles.map((file) => ({ ...file }));
  const steps: string[] = [];
  const rounds: RepairRound[] = [];
  let repairCalls = 0;

  // The learned heal-round budget is passed through, so the rule keeps working
  // inside the repair loop instead of only on the first pass.
  const healOf = (target: GeneratedFile[]) =>
    healGeneratedFiles(target, { mode: options.mode, healRounds: options.healRounds });

  // Deterministic pass first: never spend a model call on something a fixer can do.
  let heal = healOf(files);
  files.splice(0, files.length, ...heal.files);
  steps.push(...heal.steps);

  const target = files[0];
  if (!target || options.enabled === false || maxRounds === 0) {
    const verification = verifyGeneratedOutput({
      files,
      mode: options.mode,
      language: options.language,
    });
    return {
      files,
      rounds,
      heal,
      verification,
      converged: verification.status !== 'failed',
      steps,
      repairCalls: 0,
    };
  }

  let analysis = options.initialAnalysis
    ? analyzeCode(target.content, target.language, {
        filename: target.filename,
        projectFiles: files,
      })
    : analyzeFile(target, files);
  let verification = verifyGeneratedOutput({
    files,
    mode: options.mode,
    language: options.language,
  });
  let currentIssues = analysis.issues.length;

  for (let round = 1; round <= maxRounds; round++) {
    const relevant = analysis.issues.filter(repairable);
    const unrepairable = analysis.issues.filter(
      (issue) => !repairable(issue) && (issue.severity === 'error' || issue.severity === 'warning')
    );

    // Nothing actionable: stop rather than burn a call on something a rewrite
    // cannot fix (e.g. a genuinely missing dependency).
    const nothingToDo = relevant.length === 0 && verification.status !== 'failed';
    if (nothingToDo) {
      if (unrepairable.length > 0) {
        steps.push(
          `Repair loop: ${unrepairable.length} issue(s) need a dependency or manual change, not a rewrite` +
            ` (${[...new Set(unrepairable.map((issue) => issue.rule))].join(', ')}).`
        );
      } else {
        steps.push(`Repair loop: converged after ${round - 1} round(s), no remaining errors.`);
      }
      break;
    }

    const prompt = buildRepairPrompt({
      filename: target.filename,
      language: target.language,
      code: target.content,
      issues: relevant.length > 0 ? relevant : analysis.issues,
      verification,
      mode: options.mode,
      attempt: round,
      originalPrompt: options.originalPrompt,
      minimalRepair: options.minimalRepair,
      avoidRules: options.avoidRules,
    });

    let repaired: ProviderCallResult;
    try {
      repaired = await options.callModel(prompt, []);
    } catch (error) {
      steps.push(
        `Repair loop round ${round}: model call failed (${
          error instanceof Error ? error.message : String(error)
        }); keeping the previous version.`
      );
      break;
    }
    repairCalls += 1;

    // The model may return fences or prose; take the code body only.
    const candidateContent = extractCodeBlock(repaired.rawOutput, target.language);
    if (!candidateContent.trim()) {
      steps.push(`Repair loop round ${round}: model returned no usable code; stopping.`);
      break;
    }

    const candidate: GeneratedFile = { ...target, content: candidateContent };
    const candidateVerification = verifyGeneratedOutput({
      files: [candidate, ...files.slice(1)],
      mode: options.mode,
      language: options.language,
    });

    const afterHeal = healOf([candidate]);
    const healedCandidate = afterHeal.files[0] ?? candidate;
    const finalAnalysis = analyzeFile(healedCandidate, files);
    const issuesAfter = finalAnalysis.issues.length;
    const improved = issuesAfter < currentIssues;
    const verifyImproved =
      candidateVerification.status === 'failed' && verification.status !== 'failed'
        ? false
        : true;
    const accepted = improved && verifyImproved;

    rounds.push({
      round,
      issuesBefore: currentIssues,
      issuesAfter: accepted ? issuesAfter : currentIssues,
      verifiedFixes: accepted ? afterHeal.fixedCount : 0,
      verification: (accepted ? candidateVerification : verification).status,
      action: `Repair ${relevant.length} diagnostic(s) in ${target.filename}`,
      accepted,
      modelUsed: repaired.modelUsed,
    });

    if (!accepted) {
      steps.push(
        `Repair loop round ${round}: rejected the rewrite — problems went ${currentIssues} -> ${issuesAfter}.` +
          ' Keeping the previous version.'
      );
      // If a rewrite makes things worse, stop instead of thrashing.
      break;
    }

    target.content = healedCandidate.content;
    analysis = finalAnalysis;
    verification = candidateVerification;
    heal = {
      ...afterHeal,
      steps: [...heal.steps, ...afterHeal.steps],
    };
    steps.push(
      `Repair loop round ${round}: accepted — problems ${currentIssues} -> ${issuesAfter}` +
        (afterHeal.fixedCount > 0 ? `, ${afterHeal.fixedCount} deterministic fix(es)` : '')
    );
    currentIssues = issuesAfter;

    if (issuesAfter === 0 && candidateVerification.status !== 'failed') {
      steps.push(`Repair loop: clean after ${round} round(s).`);
      break;
    }
  }

  const remainingErrors = blockingIssues(analysis.issues).length;
  // Report-blocking problems are the bar; a missing external symbol is surfaced
  // in `verification`, but does not by itself mean the repair failed.
  const converged = remainingErrors === 0 && verification.status !== 'failed';
  if (!converged && rounds.length > 0) {
    steps.push(
      `Repair loop: stopped with ${remainingErrors} error(s) remaining after ${rounds.length} round(s).`
    );
  }

  return { files, rounds, heal, verification, converged, steps, repairCalls };
}

/** Pulls the first fenced block, or returns the whole payload if unfenced. */
export function extractCodeBlock(output: string, language?: string): string {
  const fenced = output.match(/```([\w+-]*)\n([\s\S]*?)```/);
  if (fenced) {
    const body = fenced[2].trim();
    if (body) return body;
  }
  const unclosed = output.match(/```([\w+-]*)\n([\s\S]*)$/);
  if (unclosed && unclosed[2].trim()) return unclosed[2].trim();
  void language;
  return output.trim();
}
