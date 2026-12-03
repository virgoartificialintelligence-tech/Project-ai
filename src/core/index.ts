import { analyzeCode } from './analyzer.js';
import { buildCommunicationPayload } from './communication.js';
import { estimateTokens } from './context.js';
import {
  accuracyReport,
  deriveRules,
  getOutcomes,
  getParked,
  recordOutcome,
  renderGuidance,
  type EvolutionRule,
} from './evolution.js';
import { healGeneratedFiles } from './healer.js';
import { repairGeneratedCode } from './repair.js';
import { enforceCodeOnly } from './enforcer.js';
import { evaluateGuardrail } from './guardrail.js';
import { formatRefusalAsCode, getCommentPrefix } from './prompts.js';
import { callCodingProvider, DEFAULT_MODELS } from './providers.js';
import {
  analyzeReferenceRepository,
  referenceLocalHints,
  renderReferenceGuidance,
  selectRelevantConcepts,
} from './referenceRepo.js';
import type { GenerateRequest, GenerateResponse, ReferenceRepositoryAnalysis } from './types.js';

export * from './types.js';
export { analyzeCode } from './analyzer.js';
export type { CodeAnalysis, DiagnosticIssue, SymbolInfo } from './analyzer.js';
export { checkTypeScriptSemantics } from './typeChecker.js';
export {
  astAddErrorHandling,
  astAddInputValidation,
  astAddJSDocComments,
  astAddMemoization,
  astAddRetryWithBackoff,
  astAddTimeoutGuard,
  astAddTimingInstrumentation,
  astAutoFix,
  astConvertCallbacksToAsync,
  astConvertJsTsToPython,
  astConvertPythonToTypeScript,
  astExtractInterface,
  astFreezeImmutability,
  astMakeAsync,
} from './astTransformer.js';
export {
  buildCommunicationPayload,
  detectClarificationNeeded,
  synthesizeDevComms,
  synthesizeRealtimeCommsCode,
} from './communication.js';
export { evaluateGuardrail } from './guardrail.js';
export { runChatAssistant } from './chat.js';
export { assistantPlugins, createPluginRegistry } from './plugins/index.js';
export type { AssistantPlugin, PluginResult } from './plugins/index.js';
export { enforceCodeOnly, createUnifiedDiff } from './enforcer.js';
export { buildSystemPrompt, formatRefusalAsCode } from './prompts.js';
export { DEFAULT_MODELS } from './providers.js';
export { analyzeReferenceRepository, renderReferenceGuidance } from './referenceRepo.js';

/** A real pipeline stage, reported to streaming callers as it happens. */
export interface PipelineStage {
  stage:
    | 'guardrail'
    | 'reference'
    | 'context'
    | 'generating'
    | 'enforcing'
    | 'healing'
    | 'repairing'
    | 'verifying'
    | 'done';
  message: string;
  /** 0..1 where meaningful; omitted when a stage has no measurable progress. */
  progress?: number;
}

export interface RunOptions {
  /** Called as each stage begins. Never throws into the pipeline. */
  onStage?: (stage: PipelineStage) => void;
}

export async function runCodeOnlyAI(
  request: GenerateRequest,
  options: RunOptions = {}
): Promise<GenerateResponse> {
  const startedAt = Date.now();
  const emit = (stage: PipelineStage) => {
    try {
      options.onStage?.(stage);
    } catch {
      // A broken progress consumer must never fail the request.
    }
  };
  emit({ stage: 'guardrail', message: 'Checking the request against the guardrail', progress: 0.05 });
  const communicationStyle = request.communicationStyle ?? 'strict';
  // The keyless `free` provider is a general chat model, not a coder: it would
  // bypass the coding guardrail and drift into prose. Coding work therefore uses
  // the provider only when it can actually be held to the code-only contract.
  const requestedProvider = request.provider ?? 'local';
  const provider = requestedProvider === 'free' ? 'local' : requestedProvider;

  const guardrail = evaluateGuardrail({
    prompt: request.prompt,
    activeCode: request.activeCode?.trim() || request.projectFiles?.map((file) => file.content).join('\n'),
    history: request.history,
    explicitMode: request.mode,
    explicitLanguage: request.language,
  });

  const mode = request.mode ?? guardrail.inferredMode;
  const reportMode = ['audit', 'review', 'security', 'performance', 'architecture', 'comms'].includes(mode);
  const strictness = reportMode ? 'pure' : request.strictness ?? 'pure';
  const primaryLanguage =
    request.language && request.language !== 'auto'
      ? request.language.toLowerCase()
      : guardrail.detectedLanguage;

  if (!guardrail.allowed) {
    const refusalCode = formatRefusalAsCode(guardrail.reason, primaryLanguage);
    return {
      allowed: false,
      guardrail,
      mode,
      strictness,
      provider,
      model: request.model?.trim() || DEFAULT_MODELS[provider],
      files: [],
      rawCode: refusalCode,
      primaryLanguage,
      refusal: guardrail.reason,
      metrics: {
        durationMs: Date.now() - startedAt,
        linesGenerated: 0,
        proseStrippedLines: 0,
      },
    };
  }

  // Self-evolution: derive behaviour rules from past outcomes. Never throws, and
  // never overrides the hard rules in the system prompt.
  const learnedRules: EvolutionRule[] = deriveRules();
  const ruleEffect = <T>(category: string, key: string, fallback: T): T => {
    const rule = learnedRules.find(
      (candidate) => candidate.active && candidate.category === category && key in candidate.effect
    );
    return (rule?.effect[key] as T | undefined) ?? fallback;
  };
  const learnedGuidance = renderGuidance(learnedRules);
  const learnedContextBudget = ruleEffect<number | undefined>('tighten_context', 'contextBudget', undefined);
  const learnedPreferTypes = ruleEffect<boolean>('include_types', 'alwaysIncludeTypes', false);
  const learnedHealRounds = ruleEffect<number | undefined>('fix_heal', 'healRounds', undefined);
  const learnedMinimalRepair = ruleEffect<boolean>('verify_repair', 'minimalRepair', false);
  const learnedAvoidRules = learnedRules
    .filter((rule) => rule.active && rule.category === 'avoid_rules')
    .map((rule) => String(rule.effect.avoidRule ?? ''))
    .filter(Boolean);

  // Attribution: only rules whose effect is actually non-default are credited
  // with shaping this run. That is what makes the before/after judgement honest.
  const appliedRules = learnedRules
    .filter((rule) => {
      if (!rule.active) return false;
      switch (rule.category) {
        case 'tighten_context':
          return learnedContextBudget !== undefined;
        case 'include_types':
          return learnedPreferTypes;
        case 'fix_heal':
          return learnedHealRounds !== undefined;
        case 'verify_repair':
          return learnedMinimalRepair;
        case 'avoid_rules':
          return String(rule.effect.avoidRule ?? '') !== '';
        default:
          return false;
      }
    })
    .map((rule) => rule.id);

  // Reference-repository learning: accept a precomputed browser analysis or
  // inspect a public repo server-side. Either way only bounded, structured
  // concepts cross into the generator — never the repository's source text.
  let referenceAnalysis: ReferenceRepositoryAnalysis | undefined = request.referenceAnalysis;
  if (!referenceAnalysis && request.referenceRepoUrl?.trim()) {
    emit({
      stage: 'reference',
      message: 'Inspecting reference repository concepts',
      progress: 0.1,
    });
    referenceAnalysis = await analyzeReferenceRepository({
      url: request.referenceRepoUrl.trim(),
      task: request.prompt,
    });
  }
  const referenceGuidance = renderReferenceGuidance(referenceAnalysis, request.prompt);
  const referenceHints = referenceLocalHints(referenceAnalysis, request.prompt);
  const referenceConcepts = selectRelevantConcepts(referenceAnalysis, request.prompt, 6);

  emit({ stage: 'context', message: 'Selecting workspace context', progress: 0.15 });
  emit({
    stage: 'generating',
    message: `Generating with ${provider}`,
    progress: 0.3,
  });
  const providerResult = await callCodingProvider({
    provider,
    model: request.model,
    apiKey: request.apiKey,
    baseUrl: request.baseUrl,
    prompt: request.prompt,
    mode,
    strictness,
    communicationStyle,
    language: primaryLanguage,
    activeCode: request.activeCode,
    activeFilename: request.activeFilename,
    projectFiles: request.projectFiles,
    history: request.history,
    contextBudget: learnedContextBudget,
    preferTypeFiles: learnedPreferTypes,
    guidance: learnedGuidance,
    referenceGuidance,
    referenceLocalHints: referenceHints,
  });

  emit({ stage: 'enforcing', message: 'Enforcing code-only output', progress: 0.55 });
  const enforced = enforceCodeOnly({
    rawOutput: providerResult.rawOutput,
    fallbackLanguage: primaryLanguage,
    strictness,
    activeCode: request.activeCode,
    activeFilename: request.activeFilename,
  });

  // Verified self-heal: fix, re-analyze, and only count what a second pass confirms.
  const steps = [...(providerResult.steps ?? [`Provider: ${provider} (${providerResult.modelUsed})`])];
  // The local engine's fix/refactor pre-pass edits the buffer before this point,
  // so hand the healer the code the user actually supplied to verify those edits.
  const originalFiles =
    request.activeCode?.trim() && request.activeFilename
      ? [{ filename: request.activeFilename, content: request.activeCode }]
      : undefined;
  const heal = healGeneratedFiles(enforced.files, {
    mode,
    originalFiles,
    // Explain mode should describe the input, not silently rewrite it.
    enabled: strictness !== 'diff' && !reportMode && mode !== 'explain' && mode !== 'comms',
    // Learned: spend a cheap deterministic pass before a paid model call.
    healRounds: learnedHealRounds,
  });
  emit({ stage: 'healing', message: 'Applying verified deterministic fixes', progress: 0.65 });
  enforced.files = heal.files;
  // Upstream (local-engine pre-pass) fixes are counted here; the repair loop below
  // adds its own verified fixes, so the total is not double-counted.
  let healedIssues = heal.fixedCount;
  steps.push(...heal.steps);
  steps.push(
    `Self-Heal verified: ${healedIssues} fix(es) confirmed by re-analysis` +
      (heal.remaining.length > 0 ? `, ${heal.remaining.length} fixable issue(s) remain` : '')
  );

  const rawCode =
    enforced.files.length === 1
      ? enforced.files[0].content
      : enforced.files
          .map((f) => {
            const pfx = getCommentPrefix(f.language);
            const suffix = pfx === '<!--' ? ' -->' : '';
            return `${pfx} file: ${f.filename}${suffix}\n${f.content}`;
          })
          .join('\n\n');

  const resolvedLanguage = enforced.files[0]?.language ?? primaryLanguage;
  const linesGenerated = rawCode ? rawCode.split('\n').length : 0;
  const primaryContent = enforced.files[0]?.content ?? rawCode;
  const analysis =
    !['diff', 'json', 'markdown', 'md', 'text', 'txt'].includes(resolvedLanguage) &&
    mode !== 'comms'
      ? analyzeCode(primaryContent, resolvedLanguage, {
          filename: enforced.files[0]?.filename,
          projectFiles: enforced.files,
        })
      : undefined;

  if (analysis) {
    steps.push(`AST Verify: Grade ${analysis.maintainabilityGrade} (C=${analysis.totalComplexity}, ${analysis.issues.length} issues)`);
  }

  // Agentic repair: feed real diagnostics back to the model and re-verify, instead
  // of hoping one shot plus deterministic fixes was enough. Runs after the first
  // heal so a model call is never spent on something a fixer can handle.
  const repairEnabled =
    !reportMode &&
    mode !== 'explain' &&
    mode !== 'comms' &&
    strictness !== 'diff' &&
    providerResult.rawOutput.trim().length > 0;
  if (repairEnabled) {
    emit({
      stage: 'repairing',
      message: 'Repairing remaining diagnostics with the model',
      progress: 0.75,
    });
  }
  const repair = await repairGeneratedCode(enforced.files, {
    mode,
    originalPrompt: request.prompt,
    language: resolvedLanguage,
    projectFiles: enforced.files,
    enabled: repairEnabled,
    // Learned adaptations from the evolution rules.
    minimalRepair: learnedMinimalRepair,
    avoidRules: learnedAvoidRules,
    callModel: async (repairPrompt) =>
      callCodingProvider({
        provider,
        model: request.model,
        apiKey: request.apiKey,
        baseUrl: request.baseUrl,
        prompt: repairPrompt,
        mode,
        strictness,
        communicationStyle,
        language: resolvedLanguage,
        activeCode: undefined,
        activeFilename: undefined,
        projectFiles: undefined,
        history: undefined,
        guidance: learnedGuidance,
        referenceGuidance,
      }),
  });
  enforced.files = repair.files;
  healedIssues += repair.heal.fixedCount;
  steps.push(...repair.steps);

  const verification = repair.verification;
  emit({
    stage: 'verifying',
    message: `Verifying output (${verification.status})`,
    progress: 0.9,
  });
  steps.push(
    `Verification: ${verification.status}` +
      (verification.checks.some((check) => check.status === 'failed')
        ? ` (${verification.checks.find((check) => check.status === 'failed')?.detail})`
        : '')
  );

  const communication = buildCommunicationPayload({
    style: communicationStyle,
    mode,
    prompt: request.prompt,
    files: enforced.files,
    analysis,
    healedIssues,
    rawOutput: providerResult.rawOutput,
    activeCode: request.activeCode,
  });

  emit({ stage: 'done', message: 'Complete', progress: 1 });

  // Close the learning loop: every run becomes evidence for the next one.
  // Outcomes are recorded only for requests that actually executed.
  const stuckRules = [
    ...new Set(
      (analysis?.issues ?? [])
        .filter((issue) => !issue.fixable)
        .map((issue) => issue.rule)
        .concat(repair.heal.remaining.map((issue) => issue.rule))
    ),
  ];
  let evolution;
  try {
    recordOutcome({
      provider,
      mode,
      language: resolvedLanguage,
      allowed: true,
      healedIssues,
      repairRounds: repair.rounds.filter((round) => round.accepted).length,
      rejectedRewrites: repair.rounds.filter((round) => !round.accepted).length,
      converged: repair.converged,
      verification: verification.status,
      remainingIssues: (analysis?.issues ?? []).length,
      stuckRules,
      contextFiles: providerResult.context?.files.length ?? 0,
      contextDropped: providerResult.context?.dropped.length ?? 0,
      contextTruncated:
        providerResult.context?.files.filter((file) => file.truncated).length ?? 0,
      contextTokens: providerResult.context?.estimatedTokens ?? 0,
      contextBudget: providerResult.context?.budget ?? 0,
      modelCalls: 1 + repair.repairCalls,
      durationMs: Date.now() - startedAt,
      // Attribution: which learned rules shaped this run, so its outcome can be
      // compared against runs where they were not in force.
      appliedRules,
    });
    const accuracy = accuracyReport(getOutcomes());
    evolution = {
      rules: learnedRules.map((rule) => ({
        id: rule.id,
        category: rule.category,
        description: rule.description,
        evidence: rule.evidence,
        active: rule.active,
        domain: rule.domain,
        trial: rule.trial,
      })),
      // What actually changed on *this* run, versus what merely exists.
      applied: appliedRules,
      active: learnedRules.filter((rule) => rule.active).map((rule) => rule.id),
      sampleCount: accuracy.total,
      accuracy: {
        rate: accuracy.rate,
        trend: accuracy.trend,
        // Measured before/after, only once both sides have runs.
        adaptedRate: accuracy.adaptedRate,
        baselineRate: accuracy.baselineRate,
      },
      reverted: [...getParked()],
      guidanceApplied: learnedGuidance.length > 0,
    };
  } catch {
    // Learning is best-effort; a failure here must never fail the request.
    evolution = undefined;
  }

  return {
    allowed: true,
    guardrail,
    mode,
    strictness,
    provider,
    model: providerResult.modelUsed,
    files: enforced.files,
    rawCode,
    primaryLanguage: resolvedLanguage,
    analysis,
    verification,
    intelligence: {
      intent: providerResult.intent ?? `${guardrail.category}_${mode}`,
      steps,
      healedIssues,
      healRounds: heal.rounds.length + repair.heal.rounds.length,
      unhealedIssues: repair.heal.remaining.length,
      repairRounds: repair.rounds.filter((round) => round.accepted).length,
      converged: repair.converged,
    },
    context: providerResult.context
      ? {
          files: providerResult.context.files.map((file) => ({
            filename: file.filename,
            reason: file.reason,
            score: file.score,
            truncated: file.truncated,
          })),
          dropped: providerResult.context.dropped,
          estimatedTokens: providerResult.context.estimatedTokens,
          budget: providerResult.context.budget,
          strategy: providerResult.context.strategy,
        }
      : undefined,
    reference: referenceAnalysis
      ? {
          repository: referenceAnalysis.repository.fullName,
          url: referenceAnalysis.repository.url,
          license: referenceAnalysis.repository.license,
          summary: referenceAnalysis.summary,
          concepts: referenceConcepts,
          filesInspected: referenceAnalysis.filesInspected.length,
          warnings: referenceAnalysis.warnings,
          guidanceApplied: referenceGuidance.length > 0,
        }
      : undefined,
    evolution,
    usage: {
      modelCalls: 1 + repair.repairCalls,
      promptTokens: estimateTokens(request.prompt),
      completionTokens: estimateTokens(rawCode),
      totalTokens:
        estimateTokens(request.prompt) +
        estimateTokens(rawCode) +
        (providerResult.context?.estimatedTokens ?? 0),
    },
    communication,
    metrics: {
      durationMs: Date.now() - startedAt,
      linesGenerated,
      proseStrippedLines: enforced.proseStrippedLines,
    },
  };
}
