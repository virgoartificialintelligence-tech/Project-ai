import { analyzeCode } from './analyzer.js';
import { enforceCodeOnly } from './enforcer.js';
import { evaluateGuardrail } from './guardrail.js';
import { formatRefusalAsCode } from './prompts.js';
import { callCodingProvider, DEFAULT_MODELS } from './providers.js';
import type { GenerateRequest, GenerateResponse } from './types.js';

export * from './types.js';
export { analyzeCode } from './analyzer.js';
export type { CodeAnalysis, DiagnosticIssue, SymbolInfo } from './analyzer.js';
export { evaluateGuardrail } from './guardrail.js';
export { enforceCodeOnly, createUnifiedDiff } from './enforcer.js';
export { buildSystemPrompt, formatRefusalAsCode } from './prompts.js';
export { DEFAULT_MODELS } from './providers.js';

export async function runCodeOnlyAI(request: GenerateRequest): Promise<GenerateResponse> {
  const startedAt = Date.now();
  const strictness = request.strictness ?? 'pure';
  const provider = request.provider ?? 'local';

  const guardrail = evaluateGuardrail({
    prompt: request.prompt,
    activeCode: request.activeCode,
    history: request.history,
    explicitMode: request.mode,
    explicitLanguage: request.language,
  });

  const mode = request.mode ?? guardrail.inferredMode;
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

  const { rawOutput, modelUsed } = await callCodingProvider({
    provider,
    model: request.model,
    apiKey: request.apiKey,
    baseUrl: request.baseUrl,
    prompt: request.prompt,
    mode,
    strictness,
    language: primaryLanguage,
    activeCode: request.activeCode,
    history: request.history,
  });

  const enforced = enforceCodeOnly({
    rawOutput,
    fallbackLanguage: primaryLanguage,
    strictness,
    activeCode: request.activeCode,
    activeFilename: request.activeFilename,
  });

  const resolvedLanguage = enforced.files[0]?.language ?? primaryLanguage;
  const linesGenerated = enforced.rawCode ? enforced.rawCode.split('\n').length : 0;
  const primaryContent = enforced.files[0]?.content ?? enforced.rawCode;
  const analysis =
    resolvedLanguage !== 'diff' && resolvedLanguage !== 'json'
      ? analyzeCode(primaryContent, resolvedLanguage)
      : undefined;

  return {
    allowed: true,
    guardrail,
    mode,
    strictness,
    provider,
    model: modelUsed,
    files: enforced.files,
    rawCode: enforced.rawCode,
    primaryLanguage: resolvedLanguage,
    analysis,
    metrics: {
      durationMs: Date.now() - startedAt,
      linesGenerated,
      proseStrippedLines: enforced.proseStrippedLines,
    },
  };
}
