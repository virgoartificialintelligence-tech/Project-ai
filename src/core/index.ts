import { analyzeCode } from './analyzer.js';
import { buildCommunicationPayload } from './communication.js';
import { healGeneratedFiles } from './healer.js';
import { verifyGeneratedOutput } from './verifier.js';
import { enforceCodeOnly } from './enforcer.js';
import { evaluateGuardrail } from './guardrail.js';
import { formatRefusalAsCode, getCommentPrefix } from './prompts.js';
import { callCodingProvider, DEFAULT_MODELS } from './providers.js';
import type { GenerateRequest, GenerateResponse } from './types.js';

export * from './types.js';
export { analyzeCode } from './analyzer.js';
export type { CodeAnalysis, DiagnosticIssue, SymbolInfo } from './analyzer.js';
export { checkTypeScriptSemantics } from './typeChecker.js';
export {
  astAddErrorHandling,
  astAddMemoization,
  astAutoFix,
  astConvertJsTsToPython,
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
export { enforceCodeOnly, createUnifiedDiff } from './enforcer.js';
export { buildSystemPrompt, formatRefusalAsCode } from './prompts.js';
export { DEFAULT_MODELS } from './providers.js';

export async function runCodeOnlyAI(request: GenerateRequest): Promise<GenerateResponse> {
  const startedAt = Date.now();
  const communicationStyle = request.communicationStyle ?? 'strict';
  const provider = request.provider ?? 'local';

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
  });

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
  });
  enforced.files = heal.files;
  const healedIssues = heal.fixedCount;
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

  const verification = verifyGeneratedOutput({
    files: enforced.files,
    mode,
    language: resolvedLanguage,
    strictness,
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
      healRounds: heal.rounds.length,
      unhealedIssues: heal.remaining.length,
    },
    communication,
    metrics: {
      durationMs: Date.now() - startedAt,
      linesGenerated,
      proseStrippedLines: enforced.proseStrippedLines,
    },
  };
}
