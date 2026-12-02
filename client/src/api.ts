/**
 * Browser-side implementations of the `/api/*` routes.
 *
 * GitHub Pages serves static files only, so the Express server and the Vercel
 * serverless handlers cannot run. Every route the UI uses is pure TypeScript
 * though (`runCodeOnlyAI` already bundles `typescript`), so the same functions
 * are called directly in the page instead of over HTTP.
 *
 * This trades the server's API-key custody for client-side keys: the user's key
 * is stored in their own browser and sent straight to the provider. That is the
 * only way to run without a backend, and the UI warns about it.
 */
import type { PipelineStage } from '../../src/core/index.js';
import type {
  ChatResponse,
  GenerateResponse,
  GuardrailResult,
  ReferenceRepositoryAnalysis,
} from '../../src/core/types.js';

/**
 * The heavy engines (and the TypeScript compiler they depend on, ~3.6 MB) are
 * imported on demand. This keeps the first paint fast: guardrail checks fire on
 * every keystroke, but generation and analysis only load when actually used.
 * Vite dedupes these, so repeated calls share one module instance.
 */
const loadCore = () => import('../../src/core/index.js');
const loadChat = () => import('../../src/core/chat.js');
const loadGuardrail = () => import('../../src/core/guardrail.js');
const loadAnalyzer = () => import('../../src/core/analyzer.js');
const loadGitHubImport = () => import('../../src/core/githubImport.js');
const loadReferenceRepo = () => import('../../src/core/referenceRepo.js');
const loadErrors = () => import('../../src/core/errors.js');
const loadEvolution = () => import('../../src/core/evolution.js');
const loadValidation = () => import('../../src/core/validation.js');

export type Result<T> = { ok: true; data: T } | { ok: false; error: string; status: number };

async function toError(error: unknown): Promise<{ ok: false; error: string; status: number }> {
  const { messageForError, statusForError } = await loadErrors();
  return { ok: false, error: messageForError(error), status: statusForError(error, 502) };
}

export async function localGenerate(payload: unknown): Promise<Result<GenerateResponse>> {
  try {
    const [{ parseGenerateRequest }, { runCodeOnlyAI }] = await Promise.all([
      loadValidation(),
      loadCore(),
    ]);
    const body = parseGenerateRequest(payload);
    return { ok: true, data: await runCodeOnlyAI(body) };
  } catch (error) {
    return toError(error);
  }
}

/**
 * Generates while reporting real pipeline stages.
 *
 * There is no server in the static build, so progress is delivered by a callback
 * rather than a stream. `onStage` receives the same stage objects the SSE
 * endpoint emits, so the UI behaves identically on both deployments.
 */
export async function localGenerateWithProgress(
  payload: unknown,
  onStage?: (stage: PipelineStage) => void
): Promise<Result<GenerateResponse>> {
  try {
    const [{ parseGenerateRequest }, { runCodeOnlyAI }] = await Promise.all([
      loadValidation(),
      loadCore(),
    ]);
    const body = parseGenerateRequest(payload);
    return { ok: true, data: await runCodeOnlyAI(body, { onStage }) };
  } catch (error) {
    return toError(error);
  }
}

export async function localChat(payload: unknown): Promise<Result<ChatResponse>> {
  try {
    const [{ parseChatRequest }, { runChatAssistant }] = await Promise.all([
      loadValidation(),
      loadChat(),
    ]);
    const body = parseChatRequest(payload);
    return { ok: true, data: await runChatAssistant(body) };
  } catch (error) {
    return toError(error);
  }
}

export async function localGuardrail(payload: {
  prompt?: string;
  activeCode?: string;
  explicitMode?: string;
  explicitLanguage?: string;
}): Promise<Result<GuardrailResult>> {
  try {
    const { evaluateGuardrail } = await loadGuardrail();
    const result = evaluateGuardrail({
      prompt: String(payload.prompt ?? ''),
      activeCode: payload.activeCode,
      explicitMode: payload.explicitMode as never,
      explicitLanguage: payload.explicitLanguage,
    });
    return { ok: true, data: result };
  } catch (error) {
    return toError(error);
  }
}

export async function localAnalyze(payload: {
  code?: string;
  language?: string;
  filename?: string;
  projectFiles?: Array<{ filename: string; language: string; content: string }>;
}) {
  try {
    const { analyzeCode } = await loadAnalyzer();
    return {
      ok: true as const,
      data: analyzeCode(String(payload.code ?? ''), String(payload.language ?? 'typescript'), {
        filename: payload.filename,
        projectFiles: payload.projectFiles as never,
      }),
    };
  } catch (error) {
    return toError(error);
  }
}

export async function localImportGitHub(payload: { url?: string }) {
  try {
    const url = String(payload.url ?? '');
    if (!url) throw new Error('Invalid payload: url string is required.');
    const { importFromGitHub } = await loadGitHubImport();
    const result = await importFromGitHub(url);
    return { ok: true as const, data: result };
  } catch (error) {
    return toError(error);
  }
}

/** Inspect a public repository and return transferable concepts, not its code. */
export async function localAnalyzeReferenceRepo(payload: {
  url?: string;
  task?: string;
}): Promise<Result<ReferenceRepositoryAnalysis>> {
  try {
    const url = String(payload.url ?? '').trim();
    if (!url) throw new Error('Invalid payload: url string is required.');
    const { analyzeReferenceRepository, normalizeReferenceAnalysis } = await loadReferenceRepo();
    const result = await analyzeReferenceRepository({
      url,
      task: typeof payload.task === 'string' ? payload.task : undefined,
    });
    const normalized = normalizeReferenceAnalysis(result);
    if (!normalized) throw new Error('Reference repository analysis returned no result.');
    return { ok: true, data: normalized };
  } catch (error) {
    return toError(error);
  }
}

/**
 * Restores learned behaviour from browser storage.
 *
 * The core keeps history in memory, so without this every reload would erase
 * everything the agent had learned. Called once on startup; corrupt or
 * old-format payloads are ignored rather than thrown.
 */
export async function hydrateLearning(stored: unknown): Promise<{ restored: number; skipped: number }> {
  try {
    const { importLearning } = await loadEvolution();
    return importLearning(stored);
  } catch {
    return { restored: 0, skipped: 0 };
  }
}

/** Snapshot of learned history for persistence. */
export async function snapshotLearning(): Promise<unknown> {
  try {
    const { exportLearning } = await loadEvolution();
    return exportLearning();
  } catch {
    return null;
  }
}

/** Clears everything the agent has learned. */
export async function clearLearning(): Promise<void> {
  const { resetLearning } = await loadEvolution();
  resetLearning();
}
