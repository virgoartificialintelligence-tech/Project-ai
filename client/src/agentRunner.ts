import type { PipelineStage } from '../../src/core/index.js';
import type {
  ChatResponse,
  CommunicationStyle,
  GeneratedFile,
  GenerateResponse,
  ProviderType,
  StrictnessMode,
  TaskMode,
} from '../../src/core/types.js';
import { localAnalyze, localChat, localGenerateWithProgress, localGuardrail } from './api.js';
import { runInBrowserSandbox, type SandboxExecutionResult } from './sandboxRunner.js';

export type AgentToolType = 'plan' | 'context' | 'codegen' | 'verify' | 'sandbox' | 'repair' | 'chat';

export interface AgentStep {
  id: string;
  title: string;
  tool: AgentToolType;
  status: 'running' | 'done' | 'error' | 'skipped';
  detail?: string;
  durationMs?: number;
  logs?: string[];
  files?: string[];
}

export interface AgentRunInput {
  prompt: string;
  mode: 'agent' | 'chat' | TaskMode;
  language?: string;
  activeCode?: string;
  activeFilename?: string;
  projectFiles: GeneratedFile[];
  provider: ProviderType;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  strictness: StrictnessMode;
  communicationStyle: CommunicationStyle;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface AgentRunResult {
  kind: 'chat' | 'code';
  steps: AgentStep[];
  chatResponse?: ChatResponse;
  generateResponse?: GenerateResponse;
  sandboxResult?: SandboxExecutionResult;
  error?: string;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function mapStageToTool(stage: PipelineStage['stage']): AgentToolType {
  switch (stage) {
    case 'guardrail':
    case 'context':
      return 'context';
    case 'generating':
    case 'reference':
      return 'codegen';
    case 'verifying':
    case 'enforcing':
      return 'verify';
    case 'repairing':
    case 'healing':
      return 'repair';
    default:
      return 'plan';
  }
}

export async function runAgentTask(
  input: AgentRunInput,
  onStepsUpdate: (steps: AgentStep[]) => void
): Promise<AgentRunResult> {
  const steps: AgentStep[] = [];
  const emit = () => onStepsUpdate([...steps]);

  const addStep = (step: Omit<AgentStep, 'id'>): AgentStep => {
    const full: AgentStep = { ...step, id: `step-${steps.length + 1}-${Date.now()}` };
    steps.push(full);
    emit();
    return full;
  };

  const updateStep = (id: string, patch: Partial<AgentStep>) => {
    const idx = steps.findIndex((s) => s.id === id);
    if (idx !== -1) {
      steps[idx] = { ...steps[idx], ...patch };
      emit();
    }
  };

  // Step 1: Plan & Intent Routing
  const planStart = nowMs();
  const planStep = addStep({
    title: 'Planning & intent analysis',
    tool: 'plan',
    status: 'running',
    detail: `Analyzing request in ${input.mode.toUpperCase()} mode...`,
  });

  const isExplicitChat = input.mode === 'chat';
  let shouldRunCodePipeline = !isExplicitChat;

  if (input.mode === 'agent') {
    const guard = await localGuardrail({
      prompt: input.prompt,
      activeCode: input.activeCode,
      explicitLanguage: input.language,
    });
    if (guard.ok && !guard.data.allowed) {
      shouldRunCodePipeline = false;
    }
  }

  updateStep(planStep.id, {
    status: 'done',
    durationMs: Math.round(nowMs() - planStart),
    detail: shouldRunCodePipeline
      ? 'Routed to autonomous coding & verification pipeline'
      : 'Routed to conversational assistant',
  });

  // Conversational branch
  if (!shouldRunCodePipeline) {
    const chatStart = nowMs();
    const chatStep = addStep({
      title: 'Generating response',
      tool: 'chat',
      status: 'running',
      detail: `Using ${input.provider} (${input.model})`,
    });

    const chatRes = await localChat({
      prompt: input.prompt,
      provider: input.provider,
      model: input.model,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      history: input.history,
      activeCode: input.activeCode,
      communicationStyle: input.communicationStyle,
    });

    if (!chatRes.ok) {
      updateStep(chatStep.id, {
        status: 'error',
        durationMs: Math.round(nowMs() - chatStart),
        detail: chatRes.error,
      });
      return { kind: 'chat', steps, error: chatRes.error };
    }

    updateStep(chatStep.id, {
      status: 'done',
      durationMs: Math.round(nowMs() - chatStart),
      detail: 'Response ready',
    });

    return { kind: 'chat', steps, chatResponse: chatRes.data };
  }

  // Autonomous Coding & Verification Pipeline
  const effectiveMode: TaskMode = input.mode === 'agent' || input.mode === 'chat' ? 'generate' : input.mode;
  let activeStageStepId: string | null = null;
  let activeStageStart = nowMs();

  const genRes = await localGenerateWithProgress(
    {
      prompt: input.prompt,
      mode: effectiveMode,
      language: input.language,
      activeCode: input.activeCode,
      projectFiles: input.projectFiles,
      provider: input.provider,
      model: input.model,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      strictness: input.strictness,
      communicationStyle: input.communicationStyle,
      history: input.history,
    },
    (stage) => {
      if (stage.stage === 'done') {
        if (activeStageStepId) {
          updateStep(activeStageStepId, {
            status: 'done',
            durationMs: Math.round(nowMs() - activeStageStart),
          });
          activeStageStepId = null;
        }
        return;
      }

      if (activeStageStepId) {
        updateStep(activeStageStepId, {
          status: 'done',
          durationMs: Math.round(nowMs() - activeStageStart),
        });
      }

      activeStageStart = nowMs();
      const step = addStep({
        title: stage.message,
        tool: mapStageToTool(stage.stage),
        status: 'running',
      });
      activeStageStepId = step.id;
    }
  );

  if (activeStageStepId) {
    updateStep(activeStageStepId, {
      status: genRes.ok ? 'done' : 'error',
      durationMs: Math.round(nowMs() - activeStageStart),
      detail: genRes.ok ? undefined : genRes.error,
    });
    activeStageStepId = null;
  }

  if (!genRes.ok) {
    return { kind: 'code', steps, error: genRes.error };
  }

  const response = genRes.data;
  const generatedFiles = response.files ?? [];

  // Step: Static Analysis on primary file
  if (generatedFiles.length > 0) {
    const primary = generatedFiles[0];
    const verifyStart = nowMs();
    const verifyStep = addStep({
      title: `Static analysis (${primary.filename})`,
      tool: 'verify',
      status: 'running',
      files: generatedFiles.map((f) => f.filename),
    });

    const analysisRes = await localAnalyze({
      code: primary.content,
      language: primary.language,
      filename: primary.filename,
      projectFiles: generatedFiles,
    });

    if (analysisRes.ok) {
      const diagCount = analysisRes.data.issues.length;
      updateStep(verifyStep.id, {
        status: 'done',
        durationMs: Math.round(nowMs() - verifyStart),
        detail:
          diagCount === 0
            ? '0 issues — clean'
            : `${diagCount} issue${diagCount === 1 ? '' : 's'} noted`,
        logs: analysisRes.data.issues.slice(0, 5).map((d: { severity: string; message: string }) => `[${d.severity}] ${d.message}`),
      });
    } else {
      updateStep(verifyStep.id, {
        status: 'done',
        durationMs: Math.round(nowMs() - verifyStart),
        detail: 'Analysis completed',
      });
    }

    // Step: Automatic Sandbox Execution for runnable JS/TS/HTML
    const runnable = generatedFiles.find((f) =>
      ['typescript', 'javascript', 'tsx', 'jsx', 'html'].includes(f.language.toLowerCase())
    );
    if (runnable) {
      const sbStart = nowMs();
      const sbStep = addStep({
        title: `Sandbox run (${runnable.filename})`,
        tool: 'sandbox',
        status: 'running',
        detail: 'Executing in isolated browser sandbox...',
      });

      try {
        const sbResult = await runInBrowserSandbox(runnable.content, runnable.language, generatedFiles);
        const hasError = Boolean(sbResult.error);
        const logLines = sbResult.logs.slice(0, 8).map((l: { level: string; text: string }) => `[${l.level}] ${l.text}`);
        if (sbResult.error) logLines.unshift(`[error] ${sbResult.error}`);

        updateStep(sbStep.id, {
          status: hasError ? 'error' : 'done',
          durationMs: Math.round(nowMs() - sbStart),
          detail: hasError
            ? `Runtime error: ${sbResult.error}`
            : sbResult.kind === 'html'
              ? 'Rendered HTML preview'
              : `Executed in ${sbResult.durationMs}ms (${sbResult.logs.length} log${sbResult.logs.length === 1 ? '' : 's'})`,
          logs: logLines,
        });

        return { kind: 'code', steps, generateResponse: response, sandboxResult: sbResult };
      } catch (err) {
        updateStep(sbStep.id, {
          status: 'error',
          durationMs: Math.round(nowMs() - sbStart),
          detail: err instanceof Error ? err.message : 'Sandbox execution failed',
        });
      }
    }
  }

  return { kind: 'code', steps, generateResponse: response };
}
