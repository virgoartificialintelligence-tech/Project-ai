import type { CodeAnalysis } from './analyzer.js';
import type { VerificationResult } from './verifier.js';

export type TaskMode =
  | 'generate'
  | 'fix'
  | 'refactor'
  | 'tests'
  | 'explain'
  | 'audit'
  | 'review'
  | 'security'
  | 'performance'
  | 'architecture'
  | 'comms';

export type StrictnessMode = 'pure' | 'comments' | 'diff';

export type CommunicationStyle = 'strict' | 'pair';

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
  communicationStyle?: CommunicationStyle;
  language?: string;
  activeCode?: string;
  activeFilename?: string;
  projectFiles?: GeneratedFile[];
  history?: ConversationTurn[];
  provider?: ProviderType;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

/** General-purpose conversation is deliberately separate from code generation. */
export interface ChatRequest {
  prompt: string;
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
  | 'code_review'
  | 'performance'
  | 'architecture'
  | 'code_explanation'
  | 'dev_comms'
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

export interface ClarifyingQuestion {
  question: string;
  suggestions: string[];
}

export interface CommunicationPayload {
  style: CommunicationStyle;
  message: string;
  clarification?: ClarifyingQuestion;
  spokenSummary: string;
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
  /** Static verification of the generated output (parse, types, intent). */
  verification?: VerificationResult;
  intelligence?: {
    intent: string;
    steps: string[];
    /** Verified fixes only: issues that re-analysis confirmed are gone. */
    healedIssues: number;
    healRounds?: number;
    /** Fixable issues that healing could not resolve. */
    unhealedIssues?: number;
  };
  communication?: CommunicationPayload;
  metrics: {
    durationMs: number;
    linesGenerated: number;
    proseStrippedLines: number;
  };
}

/** Plain assistant text; it never creates or mutates workspace files. */
export interface ChatResponse {
  content: string;
  provider: ProviderType;
  model: string;
  durationMs: number;
}
