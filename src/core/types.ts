import type { CodeAnalysis } from './analyzer.js';

export type TaskMode = 'generate' | 'fix' | 'refactor' | 'tests' | 'explain' | 'audit';

export type StrictnessMode = 'pure' | 'comments' | 'diff';

export type ProviderType =
  | 'local'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'openai-compatible';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateRequest {
  prompt: string;
  mode?: TaskMode;
  strictness?: StrictnessMode;
  language?: string;
  activeCode?: string;
  activeFilename?: string;
  history?: ConversationTurn[];
  provider?: ProviderType;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

export type GuardrailCategory =
  | 'algorithm'
  | 'web_ui'
  | 'backend_api'
  | 'database_sql'
  | 'devops_cli'
  | 'debugging'
  | 'refactoring'
  | 'testing'
  | 'security_audit'
  | 'code_explanation'
  | 'follow_up_coding'
  | 'prompt_injection'
  | 'non_coding';

export interface GuardrailResult {
  allowed: boolean;
  category: GuardrailCategory;
  confidence: number;
  detectedLanguage: string;
  inferredMode: TaskMode;
  reason: string;
  matchedSignals: string[];
}

export interface GeneratedFile {
  filename: string;
  language: string;
  content: string;
}

export interface GenerateResponse {
  allowed: boolean;
  guardrail: GuardrailResult;
  mode: TaskMode;
  strictness: StrictnessMode;
  provider: ProviderType;
  model: string;
  files: GeneratedFile[];
  rawCode: string;
  primaryLanguage: string;
  refusal?: string;
  analysis?: CodeAnalysis;
  intelligence?: {
    intent: string;
    steps: string[];
    healedIssues: number;
  };
  metrics: {
    durationMs: number;
    linesGenerated: number;
    proseStrippedLines: number;
  };
}
