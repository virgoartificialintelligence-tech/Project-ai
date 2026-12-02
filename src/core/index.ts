import { analyzeCode } from './analyzer.js';
import { astAutoFix } from './astTransformer.js';
import { buildCommunicationPayload } from './communication.js';
import { runChatAssistant } from './chat.js';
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

  // Self-Verification & AST Auto-Heal Loop on generated JS/TS files
  let healedIssues = 0;
  const steps = [...(providerResult.steps ?? [`Provider: ${provider} (${providerResult.modelUsed})`])];

  if (strictness !== 'diff' && !reportMode) {
    for (const file of enforced.files) {
      if (['typescript', 'ts', 'tsx', 'javascript', 'js', 'jsx'].includes(file.language)) {
        const preCheck = analyzeCode(file.content, file.language);
        const fixable = preCheck.issues.filter((i) => i.fixable);
        if (fixable.length > 0 && mode !== 'explain') {
          const healed = astAutoFix(file.content);
          if (healed.changes.length > 0) {
            file.content = healed.code;
            healedIssues += healed.changes.length;
            steps.push(`Self-Heal (${file.filename}): ${healed.changes.join('; ')}`);
          }
        }
      }
    }
  }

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
    intelligence: {
      intent: providerResult.intent ?? `${guardrail.category}_${mode}`,
      steps,
      healedIssues,
    },
    communication,
    metrics: {
      durationMs: Date.now() - startedAt,
      linesGenerated,
      proseStrippedLines: enforced.proseStrippedLines,
    },
  };
}
