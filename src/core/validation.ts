import { RequestError } from './errors.js';
import type {
  ChatRequest,
  CommunicationStyle,
  ConversationTurn,
  GenerateRequest,
  ProviderType,
  StrictnessMode,
  TaskMode,
} from './types.js';
import { normalizeReferenceAnalysis } from './referenceValidation.js';

export const TASK_MODES: readonly TaskMode[] = [
  'generate',
  'fix',
  'refactor',
  'tests',
  'explain',
  'audit',
  'review',
  'security',
  'performance',
  'architecture',
  'comms',
];

export const STRICTNESS_MODES: readonly StrictnessMode[] = ['pure', 'comments', 'diff'];

export const COMMUNICATION_STYLES: readonly CommunicationStyle[] = ['strict', 'pair'];

export const PROVIDER_TYPES: readonly ProviderType[] = [
  'local',
  'free',
  'openai',
  'anthropic',
  'gemini',
  'ollama',
  'openai-compatible',
];

/**
 * Languages the analyzers, enforcers, and comment-token logic actually support.
 * An arbitrary string used to reach `getCommentPrefix`, file naming, and the
 * sandbox, so unknown values are rejected instead of silently producing
 * mistyped output.
 */
export const SUPPORTED_LANGUAGES = [
  'auto',
  'typescript',
  'ts',
  'tsx',
  'javascript',
  'js',
  'jsx',
  'python',
  'py',
  'sql',
  'go',
  'rust',
  'java',
  'cpp',
  'c',
  'html',
  'css',
  'bash',
  'sh',
  'shell',
  'dockerfile',
  'json',
  'yaml',
  'yml',
  'markdown',
  'md',
  'text',
] as const;

export const MAX_PROMPT_LENGTH = 24_000;
export const MAX_STRING_FIELD_LENGTH = 2_000_000;

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError(`Invalid payload: ${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function optionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  options: { caseInsensitive?: boolean } = {}
): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  // Only language names are case/whitespace normalized ("TypeScript", " SQL ").
  // Modes, providers, and strictness stay exact so `mode: "FIX"` cannot slip
  // past equality checks downstream.
  const normalized =
    typeof value === 'string' && options.caseInsensitive ? value.trim().toLowerCase() : value;
  if (typeof normalized !== 'string' || !allowed.includes(normalized as T)) {
    throw new RequestError(
      `Invalid payload: ${field} must be one of ${allowed.join(', ')} (received ${JSON.stringify(value)}).`
    );
  }
  return normalized as T;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new RequestError(`Invalid payload: ${field} must be a string.`);
  }
  if (value.length > MAX_STRING_FIELD_LENGTH) {
    throw new RequestError(`Invalid payload: ${field} is too large.`);
  }
  return value;
}

function requiredPrompt(value: unknown): string {
  if (typeof value !== 'string') {
    throw new RequestError('Invalid payload: prompt string is required.');
  }
  if (value.length > MAX_PROMPT_LENGTH) {
    throw new RequestError('Prompt exceeds 24KB limit.', 413);
  }
  return value;
}

export function normalizeHistory(value: unknown): ConversationTurn[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new RequestError('Invalid payload: history must be an array of turns.');
  }
  const turns: ConversationTurn[] = [];
  for (const rawTurn of value) {
    if (!rawTurn || typeof rawTurn !== 'object') {
      throw new RequestError('Invalid payload: each history turn must be an object.');
    }
    const turn = rawTurn as { role?: unknown; content?: unknown };
    if (turn.role !== 'user' && turn.role !== 'assistant') {
      throw new RequestError("Invalid payload: history role must be 'user' or 'assistant'.");
    }
    if (typeof turn.content !== 'string') {
      throw new RequestError('Invalid payload: history content must be a string.');
    }
    turns.push({ role: turn.role, content: turn.content });
  }
  return turns;
}

function normalizeProjectFiles(value: unknown): GenerateRequest['projectFiles'] {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new RequestError('Invalid payload: projectFiles must be an array.');
  }
  return value.map((rawFile) => {
    if (!rawFile || typeof rawFile !== 'object') {
      throw new RequestError('Invalid payload: each project file must be an object.');
    }
    const file = rawFile as { filename?: unknown; language?: unknown; content?: unknown };
    if (typeof file.filename !== 'string' || !file.filename.trim()) {
      throw new RequestError('Invalid payload: each project file needs a filename.');
    }
    if (typeof file.content !== 'string') {
      throw new RequestError('Invalid payload: each project file needs string content.');
    }
    return {
      filename: file.filename,
      language: typeof file.language === 'string' ? file.language : 'text',
      content: file.content,
    };
  });
}

/** Validates and narrows an untrusted generate payload into a GenerateRequest. */
export function parseGenerateRequest(body: unknown): GenerateRequest {
  const raw = asRecord(body, 'body');
  const request: GenerateRequest = {
    prompt: requiredPrompt(raw.prompt),
    mode: optionalEnum(raw.mode, TASK_MODES, 'mode'),
    strictness: optionalEnum(raw.strictness, STRICTNESS_MODES, 'strictness'),
    communicationStyle: optionalEnum(raw.communicationStyle, COMMUNICATION_STYLES, 'communicationStyle'),
    language: optionalEnum(raw.language, SUPPORTED_LANGUAGES, 'language', { caseInsensitive: true }),
    activeCode: optionalString(raw.activeCode, 'activeCode'),
    activeFilename: optionalString(raw.activeFilename, 'activeFilename'),
    projectFiles: normalizeProjectFiles(raw.projectFiles),
    history: normalizeHistory(raw.history),
    provider: optionalEnum(raw.provider, PROVIDER_TYPES, 'provider'),
    apiKey: optionalString(raw.apiKey, 'apiKey'),
    model: optionalString(raw.model, 'model'),
    baseUrl: optionalString(raw.baseUrl, 'baseUrl'),
    referenceRepoUrl: optionalString(raw.referenceRepoUrl, 'referenceRepoUrl'),
    referenceAnalysis: normalizeReferenceAnalysis(raw.referenceAnalysis),
  };
  return request;
}

/** Validates and narrows an untrusted chat payload into a ChatRequest. */
export function parseChatRequest(body: unknown): ChatRequest {
  const raw = asRecord(body, 'body');
  return {
    prompt: requiredPrompt(raw.prompt),
    history: normalizeHistory(raw.history),
    provider: optionalEnum(raw.provider, PROVIDER_TYPES, 'provider'),
    apiKey: optionalString(raw.apiKey, 'apiKey'),
    model: optionalString(raw.model, 'model'),
    baseUrl: optionalString(raw.baseUrl, 'baseUrl'),
  };
}

/** Validates and narrows a repository-analysis request. */
export function parseReferenceRepoRequest(body: unknown): { url: string; task?: string } {
  const raw = asRecord(body, 'body');
  const url = optionalString(raw.url, 'url');
  if (!url?.trim()) {
    throw new RequestError('Invalid payload: url string is required.');
  }
  const task = optionalString(raw.task, 'task');
  if (task && task.length > MAX_PROMPT_LENGTH) {
    throw new RequestError('Reference task exceeds 24KB limit.', 413);
  }
  return { url: url.trim(), task: task?.trim() || undefined };
}
