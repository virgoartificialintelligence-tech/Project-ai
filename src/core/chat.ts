import { ProviderError, RequestError } from './errors.js';
import { callChatProvider } from './providers.js';
import { assistantPlugins } from './plugins/index.js';
import type { ChatRequest, ChatResponse, ConversationTurn } from './types.js';

const MAX_PROMPT_LENGTH = 24_000;
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_CHARS = 48_000;
const MAX_HISTORY_MESSAGE_CHARS = 12_000;

function normalizeHistory(history: ChatRequest['history']): ConversationTurn[] {
  if (!Array.isArray(history)) return [];

  const normalized: ConversationTurn[] = [];
  let remainingChars = MAX_HISTORY_CHARS;
  for (const turn of history.slice(-MAX_HISTORY_MESSAGES).reverse()) {
    if (
      !turn ||
      (turn.role !== 'user' && turn.role !== 'assistant') ||
      typeof turn.content !== 'string' ||
      !turn.content.trim() ||
      remainingChars <= 0
    ) {
      continue;
    }

    const content = turn.content.trim().slice(-Math.min(MAX_HISTORY_MESSAGE_CHARS, remainingChars));
    normalized.push({ role: turn.role, content });
    remainingChars -= content.length;
  }
  return normalized.reverse();
}

/** Runs ordinary assistant conversation without the code guardrail or code-file enforcer. */
export async function runChatAssistant(request: ChatRequest): Promise<ChatResponse> {
  const startedAt = Date.now();
  const prompt = typeof request.prompt === 'string' ? request.prompt.trim() : '';
  if (!prompt) throw new RequestError('Message cannot be empty.', 400);
  if (prompt.length > MAX_PROMPT_LENGTH) {
    throw new RequestError('Message exceeds the 24KB limit.', 413);
  }

  // Plugin commands are explicit and execute locally before any provider call.
  const pluginResult = await assistantPlugins.execute(prompt);
  if (pluginResult) {
    return { content: pluginResult.content, provider: 'local', model: `plugin:${pluginResult.plugin}`, durationMs: Date.now() - startedAt };
  }

  const provider = request.provider ?? 'local';
  const result = await callChatProvider({
    ...request,
    prompt,
    provider,
    history: normalizeHistory(request.history),
  });
  const content = result.rawOutput.trim();
  if (!content) {
    throw new ProviderError('The selected model returned an empty response. Try again or choose another model.');
  }

  return {
    content,
    provider,
    model: result.modelUsed,
    durationMs: Date.now() - startedAt,
  };
}
