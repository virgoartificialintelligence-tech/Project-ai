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
  | 'free'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'openai-compatible';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * A reusable idea extracted from a reference repository.
 *
 * This is deliberately a structured, bounded description rather than a copy of
 * the repository's source. `adaptation` tells the generator how to apply the
 * idea to the user's own task; `evidence` only records where the idea was seen.
 */
export interface ReferenceConcept {
  id: string;
  name: string;
  category: 'architecture' | 'technology' | 'pattern' | 'quality' | 'workflow';
  summary: string;
  adaptation: string;
  evidence: string[];
  /** Task words that make this concept relevant to local-engine generation. */
  signals?: string[];
  /** Optional trigger phrase for the deterministic local code synthesizer. */
  localHint?: string;
}

export interface ReferenceRepositoryAnalysis {
  repository: {
    owner: string;
    name: string;
    fullName: string;
    url: string;
    description: string;
    defaultBranch: string;
    primaryLanguage: string | null;
    license: string | null;
    stars: number;
    topics: string[];
  };
  /** Generated from detected facts; never a verbatim README/code excerpt. */
  summary: string;
  concepts: ReferenceConcept[];
  filesInspected: Array<{ path: string; reason: string; truncated: boolean }>;
  warnings: string[];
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
  /**
   * Reference concepts extracted from a public repository. The server can also
   * accept `referenceRepoUrl` and perform the inspection itself.
   */
  referenceAnalysis?: ReferenceRepositoryAnalysis;
  referenceRepoUrl?: string;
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
    /** Self-repair rounds where the model was asked to fix its own output. */
    repairRounds?: number;
    /** True when repair ended with no blocking problems. */
    converged?: boolean;
  };
  /** Reference repository concepts that informed this run (never copied source). */
  reference?: {
    repository: string;
    url: string;
    license: string | null;
    summary: string;
    concepts: ReferenceConcept[];
    filesInspected: number;
    warnings: string[];
    guidanceApplied: boolean;
  };
  /** Workspace context chosen for the model, and why. */
  context?: {
    files: Array<{ filename: string; reason: string; score: number; truncated: boolean }>;
    dropped: string[];
    estimatedTokens: number;
    budget: number;
    strategy: string;
  };
  /** Behaviour rules the agent derived from past outcomes and applied here. */
  evolution?: {
    rules: Array<{
      id: string;
      category: string;
      description: string;
      evidence: { support: number; total: number; detail: string };
      active: boolean;
      /** Which outcome the rule is judged on. */
      domain?: string;
      /** Outcomes observed while the rule was live. */
      trial?: {
        applied: number;
        succeeded: number;
        baseline: number;
        baselineSucceeded: number;
        verdict: string;
        delta: number | null;
        judgedAt: number;
      };
    }>;
    /** Rule ids that changed how this run executed (not merely active). */
    applied: string[];
    /** Rule ids believed to be in force for the next run. */
    active?: string[];
    sampleCount: number;
    accuracy: {
      rate: number;
      trend: string;
      /** Convergence rate on runs a learned rule shaped; null until measured. */
      adaptedRate?: number | null;
      /** Convergence rate on runs before any rule applied; null until measured. */
      baselineRate?: number | null;
    };
    /** Rules that were retired or reverted, and why. */
    reverted?: Array<{
      id: string;
      verdict: string;
      delta: number | null;
      reason: string;
      at: number;
    }>;
    guidanceApplied: boolean;
  };
  usage?: {
    /** Model calls made for this request, including repair rounds. */
    modelCalls: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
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
  /**
   * True when the provider the user selected failed and the offline responder
   * answered instead, so the reply is shown with the reason attached rather than
   * presented as if it came from the chosen model.
   */
  degraded?: boolean;
  degradedReason?: string;
}
