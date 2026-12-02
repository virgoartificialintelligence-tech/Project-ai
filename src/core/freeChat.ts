/**
 * The keyless `free` provider.
 *
 * General chat needs a language model, and a language model needs compute. If the
 * user has no key and no local server, the only thing that can answer is a shared
 * public endpoint. This module points at the free, no-signup, no-key endpoint at
 * `text.pollinations.ai` (OpenAI-compatible), which is CORS-enabled so the static
 * build can call it straight from the browser.
 *
 * It is deliberately honest about what that means: best-effort uptime, one request
 * at a time per IP, a daily cap, and prompts leaving the device. Everything here
 * is user-visible copy, not fine print, because the alternative — silently
 * forwarding someone's chat to a third party — is not ours to make quietly.
 */
import { ProviderError, RequestError } from './errors.js';

export const FREE_ENDPOINT = 'https://text.pollinations.ai/openai';
export const FREE_FALLBACK_ENDPOINT = 'https://text.pollinations.ai/';
/** Alias published by `GET https://text.pollinations.ai/models`; it resolves to the current free model. */
export const FREE_MODEL = 'openai';
/** The endpoint counts the whole prompt (system + history + turn) against this. */
export const FREE_PROMPT_LIMIT = 15_000;
export const FREE_TIMEOUT_MS = 90_000;

export interface FreeMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface FreeChatParams {
  messages: FreeMessage[];
  model?: string;
  timeoutMs?: number;
  /** Label used in error messages, e.g. "free chat endpoint". */
  label?: string;
}

interface FreeChatResult {
  content: string;
  modelUsed: string;
}

function trimMessages(messages: FreeMessage[], limit: number): FreeMessage[] {
  // Keep the system prompt and the final user turn; drop the oldest history first.
  const system = messages.filter((message) => message.role === 'system');
  const rest = messages.filter((message) => message.role !== 'system');
  let budget = limit;
  const kept: FreeMessage[] = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const cost = rest[i].content.length;
    if (cost > budget && kept.length > 0) break;
    kept.unshift({ ...rest[i], content: rest[i].content.slice(0, Math.max(budget, 1)) });
    budget -= Math.min(cost, budget);
    if (budget <= 0) break;
  }
  return [...system, ...kept];
}

function messageForStatus(status: number, body: string, label: string): string {
  const trimmed = body.trim().slice(0, 240);
  if (status === 402 || status === 429) {
    return (
      `The ${label} is at its shared rate limit (one request at a time and a daily cap per network). ` +
      `Wait about a minute and send again. Adding your own key in Settings removes the limit entirely.`
    );
  }
  if (status === 413) {
    return `The ${label} rejected the prompt as too long. Shorten the message or the conversation history and try again.`;
  }
  if (status >= 500) {
    return `The ${label} is temporarily unavailable (${status}). Try again shortly, or choose another provider in Settings.`;
  }
  return `The ${label} returned ${status}${trimmed ? `: ${trimmed}` : ''}.`;
}

/** Reads either an OpenAI-style completion or a plain-text reply. */
function readContent(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
        error?: unknown;
        message?: unknown;
      };
      const choice = parsed.choices?.[0]?.message?.content;
      if (typeof choice === 'string') return choice;
      if (Array.isArray(choice)) return choice.map((part) => part.text ?? '').join('');
    } catch {
      // Not JSON after all: fall through and treat it as plain text.
    }
  }
  return text;
}

/**
 * Calls the free endpoint. Throws a `ProviderError`/`RequestError` the caller can
 * either surface or fall back from — it never returns an empty string silently.
 */
export async function callFreeChatEndpoint(params: FreeChatParams): Promise<FreeChatResult> {
  const label = params.label ?? 'free chat endpoint';
  const model = params.model?.trim() || FREE_MODEL;
  const messages = trimMessages(params.messages, FREE_PROMPT_LIMIT);

  const attempt = async (url: string, body: unknown): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? FREE_TIMEOUT_MS);
    try {
      return await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      throw new ProviderError(
        aborted
          ? `The ${label} did not answer within ${Math.round((params.timeoutMs ?? FREE_TIMEOUT_MS) / 1000)}s. It allows one request at a time, so wait a moment and retry.`
          : `Could not reach the ${label} (${error instanceof Error ? error.message : String(error)}). Check your connection, or pick another provider in Settings.`
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await attempt(FREE_ENDPOINT, { model, messages });
  // The OpenAI-compatible route is the documented one; if it is ever retired the
  // plain `POST /` endpoint answers the same conversation as text.
  if (response.status === 404 || response.status === 405 || response.status === 501) {
    await response.text().catch(() => '');
    response = await attempt(FREE_FALLBACK_ENDPOINT, { model, messages });
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const message = messageForStatus(response.status, body, label);
    if (response.status === 413) throw new RequestError(message, 413);
    throw new ProviderError(message);
  }

  const content = readContent(await response.text()).trim();
  if (!content) {
    throw new ProviderError(`The ${label} returned an empty reply. Send the message again, or choose another provider.`);
  }
  return { content, modelUsed: model };
}
