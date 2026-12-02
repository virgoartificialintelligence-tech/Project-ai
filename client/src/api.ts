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
import { runCodeOnlyAI } from '../../src/core/index.js';
import { runChatAssistant } from '../../src/core/chat.js';
import { evaluateGuardrail } from '../../src/core/guardrail.js';
import { analyzeCode } from '../../src/core/analyzer.js';
import { importFromGitHub } from '../../src/core/githubImport.js';
import { messageForError, statusForError } from '../../src/core/errors.js';
import { parseChatRequest, parseGenerateRequest } from '../../src/core/validation.js';
import type { ChatResponse, GenerateResponse, GuardrailResult } from '../../src/core/types.js';

export type Result<T> = { ok: true; data: T } | { ok: false; error: string; status: number };

function toError(error: unknown): { ok: false; error: string; status: number } {
  return { ok: false, error: messageForError(error), status: statusForError(error, 502) };
}

export async function localGenerate(payload: unknown): Promise<Result<GenerateResponse>> {
  try {
    const body = parseGenerateRequest(payload);
    return { ok: true, data: await runCodeOnlyAI(body) };
  } catch (error) {
    return toError(error);
  }
}

export async function localChat(payload: unknown): Promise<Result<ChatResponse>> {
  try {
    const body = parseChatRequest(payload);
    return { ok: true, data: await runChatAssistant(body) };
  } catch (error) {
    return toError(error);
  }
}

export function localGuardrail(payload: {
  prompt?: string;
  activeCode?: string;
  explicitMode?: string;
  explicitLanguage?: string;
}): Result<GuardrailResult> {
  try {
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

export function localAnalyze(payload: {
  code?: string;
  language?: string;
  filename?: string;
  projectFiles?: Array<{ filename: string; language: string; content: string }>;
}) {
  try {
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
    const result = await importFromGitHub(url);
    return { ok: true as const, data: result };
  } catch (error) {
    return toError(error);
  }
}
