import {
  AlertTriangle,
  Archive,
  Check,
  Code2,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCode2,
  FolderGit2,
  Lightbulb,
  Mic,
  MicOff,
  Play,
  Plus,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CodeAnalysis } from '../../src/core/analyzer';
import type {
  ChatResponse,
  CommunicationStyle,
  GeneratedFile,
  GenerateResponse,
  GuardrailResult,
  ProviderType,
  ReferenceRepositoryAnalysis,
  StrictnessMode,
  TaskMode,
} from '../../src/core/types';
import { normalizeReferenceAnalysis } from '../../src/core/referenceValidation';
import {
  clearLearning,
  hydrateLearning,
  localAnalyze,
  localAnalyzeReferenceRepo,
  localChat,
  localGenerateWithProgress,
  localGuardrail,
  localImportGitHub,
  snapshotLearning,
} from './api';
import { safeReadJson, safeSetItem } from './storage';
import {
  describeRules,
  evolutionHeadline,
  withdrawalNotice,
  type EvolutionView,
} from './evolutionView';
import { runAgentTask, type AgentStep } from './agentRunner';
import { AgentTimeline } from './components/AgentTimeline';
import { AssistantMessage } from './components/AssistantMessage';
import { AstInspector } from './components/AstInspector';
import { CodeViewer } from './components/CodeViewer';
import { type ProviderConfig, SettingsModal } from './components/SettingsModal';
import type { SandboxExecutionResult } from './sandboxRunner';
import { downloadProjectZip } from './zipExport';

type ComposerMode = 'agent' | 'chat' | TaskMode;

interface StreamEntry {
  id: string;
  prompt: string;
  kind?: 'chat' | 'code';
  steps?: AgentStep[];
  chatResponse?: ChatResponse;
  response?: GenerateResponse;
  error?: string;
  timestamp: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const DEFAULT_MODELS: Record<ProviderType, string> = {
  local: 'codeonly-local-v1',
  free: 'openai',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
  gemini: 'gemini-2.0-flash',
  ollama: 'qwen2.5-coder:7b',
  'openai-compatible': 'gpt-4o-mini',
};

/**
 * The provider id is an internal enum; `free` and `openai-compatible` need a
 * human label so the header and the per-reply trace read like English.
 */
function providerLabel(provider: ProviderType): string {
  if (provider === 'openai-compatible') return 'Custom API';
  if (provider === 'free') return 'Free (no key)';
  if (provider === 'local') return 'Offline';
  return provider;
}

const BUGGY_SAMPLE = `// Paste any code here or click Auto-Fix / Gen Tests / Audit
var items = [10, 20, 30];

function findValue(list, target) {
  for (var i = 0; i <= list.length; i++) {
    if (list[i] == target) {
      return i;
    }
  }
  return -1;
}

console.log(findValue(items, 20));`;

const QUICK_PROMPTS: Array<{ label: string; prompt: string; mode?: ComposerMode }> = [
  { label: 'Explain a concept', prompt: 'Explain how solar panels work in simple terms', mode: 'chat' },
  { label: 'Explore plugins', prompt: '/plugins', mode: 'chat' },
  { label: 'Plan a project', prompt: 'Help me plan a community garden project step by step', mode: 'chat' },
  { label: 'Draft an email', prompt: 'Help me draft a friendly email inviting neighbors to a community event', mode: 'chat' },
  { label: 'Build an API', prompt: 'Create an Express REST API for books', mode: 'generate' },
  { label: 'Fix a bug', prompt: 'Find and fix the bug in the active file', mode: 'fix' },
  { label: 'Write tests', prompt: 'Write unit tests for the active file', mode: 'tests' },
];

const MODE_OPTIONS: Array<{ id: ComposerMode; label: string }> = [
  { id: 'agent', label: 'Agent' },
  { id: 'chat', label: 'Chat' },
  { id: 'generate', label: 'Generate' },
  { id: 'fix', label: 'Fix' },
  { id: 'refactor', label: 'Refactor' },
  { id: 'tests', label: 'Tests' },
  { id: 'explain', label: 'Explain' },
  { id: 'audit', label: 'Audit' },
  { id: 'review', label: 'Code review' },
  { id: 'security', label: 'Security' },
  { id: 'performance', label: 'Performance' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'comms', label: 'Comms' },
];

const REPORT_TASK_MODES: TaskMode[] = ['audit', 'review', 'security', 'performance', 'architecture', 'comms'];

const STRICTNESS_OPTIONS: Array<{ id: StrictnessMode; label: string }> = [
  { id: 'pure', label: 'Pure Code' },
  { id: 'comments', label: 'Code + Comments' },
  { id: 'diff', label: 'Diff' },
];

const LANGUAGES = [
  'auto',
  'typescript',
  'python',
  'javascript',
  'html',
  'sql',
  'go',
  'rust',
  'dockerfile',
  'bash',
];

const DEFAULT_WELCOME_FILES: GeneratedFile[] = [
  {
    filename: 'welcome.ts',
    language: 'typescript',
    content: [
      '// Project AI — a general assistant with a dedicated coding workspace.',
      '// General chat stays in the conversation; generated software appears here.',
      '',
      'export function projectStatus(): { chat: boolean; codeWorkspace: boolean } {',
      '  return { chat: true, codeWorkspace: true };',
      '}',
      '',
      'console.log(projectStatus());',
    ].join('\n'),
  },
];

function inferLanguageFromFilename(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    py: 'python',
    sql: 'sql',
    html: 'html',
    css: 'css',
    go: 'go',
    rs: 'rust',
    sh: 'bash',
    json: 'json',
    md: 'markdown',
  };
  return map[ext] ?? 'typescript';
}

function loadSavedSession(): {
  files: GeneratedFile[];
  activeFileIdx: number;
  stream: StreamEntry[];
  mode: ComposerMode;
  strictness: StrictnessMode;
  communicationStyle: CommunicationStyle;
  referenceAnalysis: ReferenceRepositoryAnalysis | null;
} | null {
  // Corrupt or half-written sessions from an older build must not crash the app.
  const parsed = safeReadJson<{
    files?: unknown;
    activeFileIdx?: unknown;
    stream?: unknown;
    mode?: unknown;
    strictness?: unknown;
    communicationStyle?: unknown;
    referenceAnalysis?: unknown;
  }>('codeonly_session_v1');
  if (parsed && Array.isArray(parsed.files) && parsed.files.length > 0) {
    const files = parsed.files.filter(
      (file): file is GeneratedFile =>
        Boolean(file) &&
        typeof (file as GeneratedFile).filename === 'string' &&
        typeof (file as GeneratedFile).content === 'string'
    );
    if (files.length > 0) {
      const rawIdx = typeof parsed.activeFileIdx === 'number' ? parsed.activeFileIdx : 0;
      const activeFileIdx = Math.min(Math.max(0, rawIdx), files.length - 1);
      const rawStream = Array.isArray(parsed.stream) ? (parsed.stream as StreamEntry[]) : [];
      // Drop any unsettled in-flight turn from an interrupted page reload so it
      // never stays stuck pulsing "Thinking…" forever.
      const stream = rawStream.filter(
        (entry) =>
          Boolean(entry) &&
          typeof entry.id === 'string' &&
          typeof entry.prompt === 'string' &&
          Boolean(entry.chatResponse || entry.response || entry.error)
      );
      let referenceAnalysis: ReferenceRepositoryAnalysis | null = null;
      try {
        referenceAnalysis = normalizeReferenceAnalysis(parsed.referenceAnalysis) ?? null;
      } catch {
        // A corrupt/legacy reference payload must not take down the session.
        referenceAnalysis = null;
      }
      return {
        files,
        activeFileIdx,
        stream,
        mode: (parsed.mode as ComposerMode) ?? 'agent',
        strictness: (parsed.strictness as StrictnessMode) ?? 'pure',
        communicationStyle: (parsed.communicationStyle as CommunicationStyle) ?? 'pair',
        referenceAnalysis,
      };
    }
  }
  return null;
}

const VALID_PROVIDERS: ProviderConfig['provider'][] = [
  'local',
  'free',
  'openai',
  'anthropic',
  'gemini',
  'ollama',
  'openai-compatible',
] as ProviderConfig['provider'][];

function loadSavedProviderConfig(): ProviderConfig {
  const parsed = safeReadJson<Partial<ProviderConfig>>('codeonly_provider_config');
  const fallback: ProviderConfig = {
    provider: 'local',
    model: DEFAULT_MODELS.local,
    apiKey: '',
    baseUrl: '',
  };
  if (!parsed) return fallback;
  // A stale config naming a provider we no longer support would break every call.
  const provider = VALID_PROVIDERS.includes(parsed.provider as ProviderConfig['provider'])
    ? (parsed.provider as ProviderConfig['provider'])
    : fallback.provider;
  return {
    provider,
    model: typeof parsed.model === 'string' ? parsed.model : DEFAULT_MODELS[provider],
    apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
  };
}

export function App() {
  // Restore learned behaviour once on startup so the agent does not forget
  // everything on reload. Runs before the first request, never blocks render.
  const hydrated = useRef(false);
  if (!hydrated.current) {
    hydrated.current = true;
    const stored = safeReadJson<unknown>('codeonly_learning_v1');
    if (stored) void hydrateLearning(stored);
  }

  // How many runs the agent has learned from, so Settings can show what a reset
  // would discard instead of offering a blind destructive button.
  const [learnedRuns, setLearnedRuns] = useState(0);

  const savedSession = useRef(loadSavedSession()).current;
  const savedMode = savedSession?.mode ?? 'agent';
  const savedTaskMode: TaskMode = savedMode === 'chat' || savedMode === 'agent' ? 'generate' : savedMode;
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<ComposerMode>(savedMode);
  const [strictness, setStrictness] = useState<StrictnessMode>(
    REPORT_TASK_MODES.includes(savedTaskMode) ? 'pure' : savedSession?.strictness ?? 'pure'
  );
  const [communicationStyle, setCommunicationStyle] = useState<CommunicationStyle>(
    savedSession?.communicationStyle ?? 'pair'
  );
  const [language, setLanguage] = useState('auto');
  const [useActiveContext, setUseActiveContext] = useState(false);
  const [mobileTab, setMobileTab] = useState<'terminal' | 'studio'>('terminal');

  const [providerConfig, setProviderConfig] = useState<ProviderConfig>(loadSavedProviderConfig);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [githubModalOpen, setGithubModalOpen] = useState(false);
  const [githubUrl, setGithubUrl] = useState('');
  const [githubImporting, setGithubImporting] = useState(false);
  const [githubError, setGithubError] = useState('');
  const [referenceModalOpen, setReferenceModalOpen] = useState(false);
  const [referenceUrl, setReferenceUrl] = useState(
    savedSession?.referenceAnalysis?.repository.url ?? ''
  );
  const [referenceTask, setReferenceTask] = useState('');
  const [referenceAnalyzing, setReferenceAnalyzing] = useState(false);
  const [referenceError, setReferenceError] = useState('');
  const [referenceAnalysis, setReferenceAnalysis] = useState<ReferenceRepositoryAnalysis | null>(
    savedSession?.referenceAnalysis ?? null
  );

  const [newFileModalOpen, setNewFileModalOpen] = useState(false);
  const [newFilename, setNewFilename] = useState('');

  const [stream, setStream] = useState<StreamEntry[]>(savedSession?.stream ?? []);
  const [loading, setLoading] = useState(false);
  const [currentStage, setCurrentStage] = useState<string | null>(null);
  // Tracks the active in-flight turn ID so cancelling immediately frees the UI
  // and prevents late completions from overwriting newer state.
  const activeRequestIdRef = useRef<string | null>(null);
  const [liveGuardrail, setLiveGuardrail] = useState<GuardrailResult | null>(null);

  // Voice Input & Audio Output State
  const [listening, setListening] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const [files, setFiles] = useState<GeneratedFile[]>(
    savedSession?.files ?? DEFAULT_WELCOME_FILES
  );
  const [activeFileIdx, setActiveFileIdx] = useState(savedSession?.activeFileIdx ?? 0);
  const [editable, setEditable] = useState(false);
  const [copied, setCopied] = useState(false);
  const [astAnalysis, setAstAnalysis] = useState<CodeAnalysis | null>(null);

  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [sandboxRunning, setSandboxRunning] = useState(false);
  const [sandboxResult, setSandboxResult] = useState<SandboxExecutionResult | null>(null);

  const chatScrollRef = useRef<HTMLDivElement>(null);

  // Close open <details> dropdowns when clicking outside or pressing Escape.
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      document.querySelectorAll('details[open]').forEach((details) => {
        if (target && !details.contains(target)) {
          details.removeAttribute('open');
        }
      });
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        document.querySelectorAll('details[open]').forEach((details) => {
          details.removeAttribute('open');
        });
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    try {
      safeSetItem('codeonly_provider_config', JSON.stringify(providerConfig));
    } catch {
      // ignore
    }
  }, [providerConfig]);

  useEffect(() => {
    // Persist what the agent has learned alongside the session.
    void snapshotLearning().then((snapshot) => {
      if (!snapshot) return;
      safeSetItem('codeonly_learning_v1', JSON.stringify(snapshot));
      const samples = (snapshot as { samples?: unknown[] }).samples;
      if (Array.isArray(samples)) setLearnedRuns(samples.length);
    });
  }, [stream.length]);

  useEffect(() => {
    // Only persist settled entries so an interrupted reload never leaves a
    // permanent "Thinking…" placeholder in storage.
    const settledStream = stream
      .filter((entry) => Boolean(entry.chatResponse || entry.response || entry.error))
      .slice(-20);
    safeSetItem(
      'codeonly_session_v1',
      JSON.stringify({
        files,
        activeFileIdx,
        stream: settledStream,
        mode,
        strictness,
        communicationStyle,
        referenceAnalysis,
      })
    );
  }, [files, activeFileIdx, stream, mode, strictness, communicationStyle, referenceAnalysis]);

  useEffect(() => {
    if (stream.length === 0) return;
    const container = chatScrollRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  }, [stream]);

  const safeActiveIdx = Math.min(Math.max(0, activeFileIdx), Math.max(0, files.length - 1));
  const activeFile = files[safeActiveIdx] ?? files[0];
  const isChatMode = mode === 'chat';
  const isReportMode = mode !== 'chat' && mode !== 'agent' && REPORT_TASK_MODES.includes(mode);

  const applyGeneratedFiles = (nextFiles: GeneratedFile[], taskMode: TaskMode) => {
    if (!Array.isArray(nextFiles) || nextFiles.length === 0) return;
    if (REPORT_TASK_MODES.includes(taskMode)) {
      setFiles((prev) => {
        const outputNames = new Set(nextFiles.map((file) => file.filename));
        const workspaceFiles = prev.filter((file) => !outputNames.has(file.filename));
        const updatedFiles = [...workspaceFiles, ...nextFiles];
        setActiveFileIdx(updatedFiles.length - 1);
        return updatedFiles;
      });
    } else {
      setFiles(nextFiles);
      setActiveFileIdx(0);
    }
  };

  const speakText = (text: string, id: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    if (speakingId === id) {
      setSpeakingId(null);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.03;
    utterance.onend = () => setSpeakingId(null);
    utterance.onerror = () => setSpeakingId(null);
    setSpeakingId(id);
    window.speechSynthesis.speak(utterance);
  };

  const toggleVoiceInput = () => {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (event) => {
      const transcript = Array.from(event.results)
        .map((r) => r[0]?.transcript ?? '')
        .join(' ')
        .trim();
      if (transcript) setPrompt(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  // Live Guardrail pre-check as user types
  useEffect(() => {
    const trimmed = prompt.trim();
    if (!trimmed || mode === 'chat') {
      setLiveGuardrail(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await localGuardrail({
          prompt: trimmed,
          activeCode: useActiveContext || mode !== 'generate' ? activeFile?.content : undefined,
          explicitMode: mode,
          explicitLanguage: language,
        });
        if (!cancelled && result.ok) {
          setLiveGuardrail(result.data);
        }
      } catch {
        // ignore transient errors
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [prompt, mode, language, useActiveContext, activeFile?.content]);

  // Live AST inspection on active file
  useEffect(() => {
    if (!activeFile || ['diff', 'json', 'markdown', 'md', 'text', 'txt'].includes(activeFile.language)) {
      setAstAnalysis(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await localAnalyze({
          code: activeFile.content,
          language: activeFile.language,
          filename: activeFile.filename,
          // Only send neighbouring files needed for import resolution, capped so a
          // large workspace does not upload megabytes on every keystroke.
          projectFiles: files
            .filter((file) => file.filename !== activeFile.filename)
            .slice(0, 12)
            .map((file) => ({ ...file, content: file.content.slice(0, 20_000) })),
        });
        if (!cancelled && result.ok) {
          setAstAnalysis(result.data as CodeAnalysis);
        }
      } catch {
        // ignore
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeFile?.content, activeFile?.language, activeFile?.filename, files]);

  const handleModeChange = (nextMode: ComposerMode) => {
    setMode(nextMode);
    if (nextMode === 'chat') {
      setLiveGuardrail(null);
      return;
    }
    if (nextMode !== 'generate') {
      setUseActiveContext(true);
    }
    if (nextMode !== 'agent' && REPORT_TASK_MODES.includes(nextMode)) {
      setStrictness('pure');
    }
  };

  const handleCancelRequest = () => {
    const cancelledId = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    setLoading(false);
    setCurrentStage(null);
    if (cancelledId) {
      setStream((prev) =>
        prev.map((item) =>
          item.id === cancelledId && !item.response && !item.chatResponse
            ? { ...item, error: 'Request cancelled.' }
            : item
        )
      );
    }
  };

  const submitPrompt = async (overridePrompt?: string, overrideMode?: ComposerMode) => {
    const text = (overridePrompt ?? prompt).trim();
    if (!text || loading) return;

    const effectiveMode = overrideMode ?? mode;
    const entryId = crypto.randomUUID();
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    if (!overridePrompt) setPrompt('');
    activeRequestIdRef.current = entryId;
    setLoading(true);
    setCurrentStage(null);
    setStream((prev) => [
      ...prev,
      {
        id: entryId,
        prompt: text,
        kind: effectiveMode === 'chat' ? 'chat' : 'code',
        timestamp: time,
      },
    ]);

    try {
      if (effectiveMode === 'agent') {
        const history = stream
          .filter((entry) => (entry.chatResponse && !entry.chatResponse.model.startsWith('plugin:')) || entry.response?.allowed)
          .slice(-6)
          .flatMap((entry) => [
            { role: 'user' as const, content: entry.prompt },
            {
              role: 'assistant' as const,
              content: entry.chatResponse?.content ?? entry.response?.rawCode ?? '',
            },
          ]);

        const agentResult = await runAgentTask(
          {
            prompt: text,
            mode: 'agent',
            language,
            activeCode: useActiveContext ? activeFile?.content : undefined,
            activeFilename: useActiveContext ? activeFile?.filename : undefined,
            projectFiles: useActiveContext ? files : [],
            provider: providerConfig.provider,
            model: providerConfig.model,
            apiKey: providerConfig.apiKey || undefined,
            baseUrl: providerConfig.baseUrl || undefined,
            strictness,
            communicationStyle,
            history,
          },
          (steps) => {
            if (activeRequestIdRef.current !== entryId) return;
            setStream((prev) =>
              prev.map((item) => (item.id === entryId ? { ...item, steps } : item))
            );
          }
        );

        if (activeRequestIdRef.current !== entryId) return;

        if (agentResult.error) {
          throw new Error(agentResult.error);
        }

        if (agentResult.kind === 'chat' && agentResult.chatResponse) {
          setStream((prev) =>
            prev.map((item) =>
              item.id === entryId
                ? { ...item, kind: 'chat', steps: agentResult.steps, chatResponse: agentResult.chatResponse }
                : item
            )
          );
          if (autoSpeak) speakText(agentResult.chatResponse.content, entryId);
          return;
        }

        if (agentResult.generateResponse) {
          const genResp = agentResult.generateResponse;
          if (genResp.files && genResp.files.length > 0) {
            setFiles((prev) => {
              const next = [...prev];
              for (const file of genResp.files) {
                const idx = next.findIndex((f) => f.filename === file.filename);
                if (idx >= 0) next[idx] = file;
                else next.push(file);
              }
              return next;
            });
            setActiveFileIdx(0);
          }
          if (agentResult.sandboxResult) {
            setSandboxResult(agentResult.sandboxResult);
          }
          setStream((prev) =>
            prev.map((item) =>
              item.id === entryId
                ? { ...item, kind: 'code', steps: agentResult.steps, response: genResp }
                : item
            )
          );
          return;
        }
      }

      if (effectiveMode === 'chat') {
        const history = stream
          .filter((entry) => (entry.chatResponse && !entry.chatResponse.model.startsWith('plugin:')) || entry.response?.allowed)
          .slice(-6)
          .flatMap((entry) => [
            { role: 'user' as const, content: entry.prompt },
            {
              role: 'assistant' as const,
              content: entry.chatResponse?.content ?? entry.response?.rawCode ?? '',
            },
          ]);
        const result = await localChat({
          prompt: text,
          history,
          provider: providerConfig.provider,
          model: providerConfig.model,
          apiKey: providerConfig.apiKey || undefined,
          baseUrl: providerConfig.baseUrl || undefined,
        });
        if (activeRequestIdRef.current !== entryId) return;

        let chatResponse: ChatResponse;
        if (result.ok) {
          chatResponse = result.data as ChatResponse;
        } else {
          // Last resort, so a chat turn never dead-ends: when a cloud or free
          // provider fails (rate limit, missing key, offline), the built-in
          // offline responder answers instead and the reason is shown above it.
          if (providerConfig.provider === 'local' || /^\/plugins?(?:\s|$)/i.test(text)) throw new Error(result.error);
          const offline = await localChat({ prompt: text, history, provider: 'local' });
          if (activeRequestIdRef.current !== entryId) return;
          if (!offline.ok) throw new Error(result.error);
          chatResponse = {
            ...(offline.data as ChatResponse),
            degraded: true,
            degradedReason: result.error,
          };
        }
        setStream((prev) =>
          prev.map((item) => (item.id === entryId ? { ...item, chatResponse } : item))
        );
        if (autoSpeak) speakText(chatResponse.content, entryId);
        return;
      }

      const codeMode = effectiveMode;
      const history = stream
        .filter((entry) => entry.response?.allowed)
        .slice(-4)
        .flatMap((entry) => [
          { role: 'user' as const, content: entry.prompt },
          { role: 'assistant' as const, content: entry.response!.rawCode },
        ]);
      const shouldIncludeCode = useActiveContext || codeMode !== 'generate';

      const result = await localGenerateWithProgress(
        {
          prompt: text,
          mode: codeMode,
          strictness,
          communicationStyle,
          language,
          activeCode: shouldIncludeCode ? activeFile?.content : undefined,
          activeFilename: shouldIncludeCode ? activeFile?.filename : undefined,
          projectFiles: shouldIncludeCode ? files : undefined,
          history,
          provider: providerConfig.provider,
          model: providerConfig.model,
          apiKey: providerConfig.apiKey || undefined,
          baseUrl: providerConfig.baseUrl || undefined,
          referenceAnalysis: referenceAnalysis ?? undefined,
        },
        (stage) => {
          if (activeRequestIdRef.current === entryId) {
            setCurrentStage(stage.message);
          }
        }
      );

      // A cancelled turn must not apply its result over newer edits.
      if (activeRequestIdRef.current !== entryId) return;

      if (!result.ok) throw new Error(result.error);

      const response = result.data as GenerateResponse;
      setStream((prev) =>
        prev.map((item) => (item.id === entryId ? { ...item, response } : item))
      );

      if (response.allowed && Array.isArray(response.files) && response.files.length > 0) {
        applyGeneratedFiles(response.files, response.mode);
        setEditable(false);
        setSandboxResult(null);
        if (response.analysis) setAstAnalysis(response.analysis);
        if (autoSpeak && response.communication?.spokenSummary) {
          speakText(response.communication.spokenSummary, entryId);
        }
        setMobileTab('studio');
      } else if (autoSpeak && !response.allowed) {
        speakText(`Blocked. ${response.refusal ?? 'Non-coding request rejected.'}`, entryId);
      }
    } catch (err) {
      if (activeRequestIdRef.current !== entryId) return;
      const message = err instanceof Error ? err.message : 'Request failed';
      setStream((prev) =>
        prev.map((item) => (item.id === entryId ? { ...item, error: message } : item))
      );
    } finally {
      if (activeRequestIdRef.current === entryId) {
        activeRequestIdRef.current = null;
        setLoading(false);
        setCurrentStage(null);
      }
    }
  };

  const handleCopy = async () => {
    if (!activeFile) return;
    await navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownload = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRunSandbox = async () => {
    if (!activeFile) return;
    setSandboxOpen(true);
    setSandboxRunning(true);
    setSandboxResult(null);
    try {
      // Dynamically imported so the TypeScript compiler is not in the initial bundle.
      const { runInBrowserSandbox } = await import('./sandboxRunner');
      const result = await runInBrowserSandbox(activeFile.content, activeFile.language, files);
      setSandboxResult(result);
    } finally {
      setSandboxRunning(false);
    }
  };

  const openNewFileModal = () => {
    setNewFilename(`file${files.length + 1}.ts`);
    setNewFileModalOpen(true);
  };

  const handleCreateNewFile = () => {
    const filename = newFilename.trim();
    if (!filename) return;
    const lang = inferLanguageFromFilename(filename);
    setFiles((prev) => {
      const next = [...prev, { filename, language: lang, content: '' }];
      setActiveFileIdx(next.length - 1);
      return next;
    });
    setEditable(true);
    setNewFileModalOpen(false);
    setNewFilename('');
    setMobileTab('studio');
  };

  const handleDeleteFile = (idx: number) => {
    if (files.length <= 1) return;
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    setActiveFileIdx((curr) => (curr >= idx ? Math.max(0, curr - 1) : curr));
  };

  const handleImportGitHub = async () => {
    if (!githubUrl.trim() || githubImporting) return;
    setGithubImporting(true);
    setGithubError('');
    try {
      const result = await localImportGitHub({ url: githubUrl.trim() });
      if (!result.ok) throw new Error(result.error);
      const imported = result.data as { files?: GeneratedFile[] };
      if (Array.isArray(imported.files) && imported.files.length > 0) {
        setFiles(imported.files);
        setActiveFileIdx(0);
        setUseActiveContext(true);
        setGithubModalOpen(false);
        setGithubUrl('');
        setMobileTab('studio');
      }
    } catch (err) {
      setGithubError(err instanceof Error ? err.message : 'GitHub import failed');
    } finally {
      setGithubImporting(false);
    }
  };

  const openReferenceModal = () => {
    setReferenceError('');
    setReferenceTask((current) => current || prompt.trim());
    setReferenceModalOpen(true);
  };

  const handleAnalyzeReference = async () => {
    if (!referenceUrl.trim() || referenceAnalyzing) return;
    setReferenceAnalyzing(true);
    setReferenceError('');
    try {
      const result = await localAnalyzeReferenceRepo({
        url: referenceUrl.trim(),
        task: referenceTask.trim() || prompt.trim(),
      });
      if (!result.ok) throw new Error(result.error);
      setReferenceAnalysis(result.data);
    } catch (err) {
      setReferenceError(err instanceof Error ? err.message : 'Reference analysis failed');
    } finally {
      setReferenceAnalyzing(false);
    }
  };

  const handleUseReference = () => {
    if (!referenceAnalysis) return;
    setReferenceModalOpen(false);
    setMode('generate');
    if (referenceTask.trim()) setPrompt(referenceTask.trim());
    setMobileTab('terminal');
  };

  const handleLoadBuggySample = () => {
    setFiles([{ filename: 'buggy.js', language: 'javascript', content: BUGGY_SAMPLE }]);
    setActiveFileIdx(0);
    setEditable(false);
    setUseActiveContext(true);
    setMode('fix');
    setMobileTab('studio');
  };

  const updateActiveFileContent = (nextContent: string) => {
    setFiles((prev) =>
      prev.map((f, idx) => (idx === safeActiveIdx ? { ...f, content: nextContent } : f))
    );
  };

  return (
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <header className="z-10 flex h-14 shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10">
            <Code2 className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-100">Project AI</h1>
            <p className="hidden text-[11px] text-zinc-500 sm:block">Your all-round assistant and coding workspace</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          aria-label="Open model settings"
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <Settings2 className="h-3.5 w-3.5 text-emerald-400" />
          <span>Settings</span>
          <span className="hidden border-l border-zinc-700 pl-2 capitalize text-zinc-500 sm:inline">
            {providerLabel(providerConfig.provider)}
          </span>
        </button>
      </header>

      <div className="grid shrink-0 grid-cols-2 border-b border-zinc-800 bg-zinc-950 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileTab('terminal')}
          className={`border-b-2 py-2.5 text-sm font-medium transition ${
            mobileTab === 'terminal'
              ? 'border-emerald-400 text-zinc-100'
              : 'border-transparent text-zinc-500 hover:text-zinc-300'
          }`}
        >
          Chat{stream.length > 0 ? ` (${stream.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('studio')}
          className={`border-b-2 py-2.5 text-sm font-medium transition ${
            mobileTab === 'studio'
              ? 'border-emerald-400 text-zinc-100'
              : 'border-transparent text-zinc-500 hover:text-zinc-300'
          }`}
        >
          Code{files.length > 1 ? ` (${files.length})` : ''}
        </button>
      </div>

      <main className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden lg:grid-cols-12">
        <section
          className={`${
            mobileTab === 'terminal' ? 'flex' : 'hidden lg:flex'
          } h-full min-h-0 min-w-0 flex-col overflow-hidden border-zinc-800/80 bg-zinc-950 lg:col-span-5 lg:border-r`}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/70 px-4 py-3 sm:px-5">
            <div>
              <h2 className="text-sm font-medium text-zinc-100">Chat</h2>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {isChatMode ? 'Ask about anything, or switch to a code task' : 'Describe what you want to build'}
              </p>
            </div>
            {stream.length > 0 && (
              <button
                type="button"
                onClick={() => setStream([])}
                aria-label="Clear conversation"
                title="Clear conversation"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">New chat</span>
              </button>
            )}
          </div>

          <div
            ref={chatScrollRef}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-5"
          >
            {stream.length === 0 ? (
              <div className="mx-auto my-auto flex w-full max-w-md flex-col py-4">
                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
                  <Sparkles className="h-5 w-5" />
                </div>
                <h3 className="text-xl font-semibold tracking-tight text-zinc-100">
                  {isChatMode ? 'What can I help with?' : 'What would you like to build?'}
                </h3>
                <p className="mt-2 max-w-sm text-sm leading-relaxed text-zinc-400">
                  {isChatMode
                    ? 'Ask questions, brainstorm, plan, or write. Use /plugins to explore built-in tools, or switch to a code task for generated files.'
                    : 'Describe a feature, share a bug, or ask for tests. Generated code will appear in the workspace.'}
                </p>
                {isChatMode && providerConfig.provider === 'local' && (
                  <p className="mt-3 max-w-sm rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs leading-relaxed text-emerald-200/80">
                    Chat runs offline with the built-in responder — no key, no network. It answers arithmetic,
                    conversions, dates, text questions, pasted code, and common technical topics exactly, and says
                    so when a question needs a real model. For open-ended answers, Settings has a{' '}
                    <span className="font-mono">free</span> option that needs no key or sign-up.
                  </p>
                )}
                <div className="mt-6 flex flex-wrap gap-2">
                  {QUICK_PROMPTS.map((quickPrompt) => (
                    <button
                      key={quickPrompt.label}
                      type="button"
                      onClick={() => {
                        handleModeChange(quickPrompt.mode ?? 'generate');
                        submitPrompt(quickPrompt.prompt, quickPrompt.mode ?? 'generate');
                      }}
                      disabled={loading}
                      className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-left text-xs text-zinc-300 transition hover:border-emerald-500/40 hover:bg-zinc-900 hover:text-emerald-200 disabled:opacity-50"
                    >
                      {quickPrompt.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                {stream.map((entry) => {
                  const response = entry.response;
                  const chatResponse = entry.chatResponse;
                  const isChatEntry = entry.kind === 'chat' || Boolean(chatResponse);
                  return (
                    <article key={entry.id} className="space-y-3">
                      <div className="flex justify-end">
                        <div className="max-w-[90%] overflow-hidden rounded-2xl rounded-br-md bg-zinc-800/80 px-3.5 py-3">
                          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100">
                            {entry.prompt}
                          </p>
                          <p className="mt-1.5 text-right text-[10px] text-zinc-500">{entry.timestamp}</p>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-500/20 bg-emerald-500/10">
                          {isChatEntry
                            ? <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                            : <Code2 className="h-3.5 w-3.5 text-emerald-400" />}
                        </div>
                        <div className="min-w-0 flex-1 space-y-3 pt-1">
                          {entry.steps && entry.steps.length > 0 && (
                            <AgentTimeline
                              steps={entry.steps}
                              isRunning={!response && !chatResponse && !entry.error}
                            />
                          )}

                          {!response && !chatResponse && !entry.error && (!entry.steps || entry.steps.length === 0) && (
                            <p className="animate-pulse text-sm text-zinc-400">Thinking…</p>
                          )}

                          {entry.error && (
                            <div className="flex items-start gap-2 rounded-xl border border-rose-500/20 bg-rose-500/5 px-3 py-2.5 text-sm text-rose-300">
                              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                              <span className="break-words">{entry.error}</span>
                            </div>
                          )}

                          {chatResponse && (
                            <div className="space-y-3">
                              {chatResponse.degraded && chatResponse.degradedReason && (
                                <p className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed text-amber-200/80">
                                  {chatResponse.degradedReason} Answered offline below instead.
                                </p>
                              )}
                              <AssistantMessage content={chatResponse.content} />
                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-900 pt-2">
                                <span className="text-[10px] text-zinc-600">
                                  {chatResponse.model.startsWith('plugin:') ? 'Plugin' : chatResponse.degraded ? 'Offline fallback' : providerLabel(chatResponse.provider)} ·{' '}
                                  {chatResponse.model}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => speakText(chatResponse.content, entry.id)}
                                  className="inline-flex items-center gap-1.5 text-xs text-zinc-500 transition hover:text-zinc-200"
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                  {speakingId === entry.id ? 'Stop reading' : 'Read response'}
                                </button>
                              </div>
                            </div>
                          )}

                          {response?.allowed && (
                            <div className="space-y-3">
                              {response.communication?.style === 'pair' && response.communication.message && (
                                <p className="text-sm leading-relaxed text-zinc-300">
                                  {response.communication.message}
                                </p>
                              )}

                              {response.reference && (
                                <div className="rounded-xl border border-violet-500/20 bg-violet-500/5 p-3">
                                  <div className="flex items-center gap-2 text-xs font-medium text-violet-200">
                                    <Lightbulb className="h-3.5 w-3.5" />
                                    Concepts adapted from {response.reference.repository}
                                  </div>
                                  <p className="mt-1.5 text-[11px] leading-relaxed text-violet-200/70">
                                    {response.reference.concepts.map((concept) => concept.name).join(' · ') ||
                                      'No transferable concepts were established.'}
                                  </p>
                                  <p className="mt-1 text-[10px] text-violet-200/50">
                                    {response.reference.filesInspected} files inspected
                                    {response.reference.license ? ` · ${response.reference.license}` : ' · no license reported'}
                                    {' · '}Ideas only; no source copied.
                                  </p>
                                </div>
                              )}

                              {response.communication?.clarification && (
                                <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                                  <p className="text-sm text-zinc-200">
                                    {response.communication.clarification.question}
                                  </p>
                                  <div className="mt-2 flex flex-wrap gap-1.5">
                                    {response.communication.clarification.suggestions.map((suggestion) => (
                                      <button
                                        key={suggestion}
                                        type="button"
                                        onClick={() => submitPrompt(suggestion, 'generate')}
                                        disabled={loading}
                                        className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-200 disabled:opacity-50"
                                      >
                                        {suggestion}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  applyGeneratedFiles(response.files, response.mode);
                                  setMobileTab('studio');
                                }}
                                className="group flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 text-left transition hover:border-emerald-500/30 hover:bg-zinc-900"
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                                    Code is ready
                                  </span>
                                  <span className="mt-1 block truncate text-xs text-zinc-500">
                                    {response.files.map((file) => file.filename).join(' · ')}
                                  </span>
                                  {response.verification && (
                                    <span
                                      className={`mt-1.5 inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                                        response.verification.status === 'failed'
                                          ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                                          : response.verification.status === 'warned'
                                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                                            : response.verification.status === 'passed'
                                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                              : 'border-zinc-700 bg-zinc-900 text-zinc-400'
                                      }`}
                                      title={response.verification.checks
                                        .map((check) => `${check.status.toUpperCase()} ${check.name}: ${check.detail}`)
                                        .join('\n')}
                                    >
                                      {response.verification.status === 'failed'
                                        ? 'Verification failed'
                                        : response.verification.status === 'warned'
                                          ? 'Verified with warnings'
                                          : response.verification.status === 'passed'
                                            ? 'Verified'
                                            : 'Not verified'}
                                    </span>
                                  )}
                                  {typeof response.intelligence?.unhealedIssues === 'number' &&
                                    response.intelligence.unhealedIssues > 0 && (
                                      <span className="mt-1 block text-[10px] text-amber-300/80">
                                        {response.intelligence.unhealedIssues} fixable issue(s) remain — review before use
                                      </span>
                                    )}
                                  {(response.intelligence?.repairRounds ?? 0) > 0 && (
                                    <span
                                      className="mt-1 block text-[10px] text-sky-300/80"
                                      title={response.intelligence?.steps
                                        .filter((step) => step.startsWith('Repair loop'))
                                        .join('\n')}
                                    >
                                      Self-repaired in {response.intelligence?.repairRounds} round
                                      {response.intelligence?.repairRounds === 1 ? '' : 's'}
                                      {response.intelligence?.converged === false ? ' (issues remain)' : ''}
                                    </span>
                                  )}
                                  {response.evolution &&
                                    response.evolution.applied.length > 0 && (
                                      <span
                                        className="mt-1 block text-[10px] text-violet-300/80"
                                        title={describeRules(
                                          response.evolution as unknown as EvolutionView
                                        )}
                                      >
                                        {evolutionHeadline(
                                          response.evolution as unknown as EvolutionView
                                        )}
                                      </span>
                                    )}
                                  {response.evolution &&
                                    withdrawalNotice(
                                      response.evolution as unknown as EvolutionView
                                    ) && (
                                      <span
                                        className="mt-1 block text-[10px] text-amber-300/70"
                                        title={response.evolution.reverted
                                          ?.map((entry) => entry.reason)
                                          .join('\n')}
                                      >
                                        {withdrawalNotice(
                                          response.evolution as unknown as EvolutionView
                                        )}
                                      </span>
                                    )}
                                  {response.context &&
                                    response.context.files.length > 0 &&
                                    (response.usage?.modelCalls ?? 0) > 1 && (
                                      <span
                                        className="mt-1 block text-[10px] text-zinc-500"
                                        title={response.context.files
                                          .map((file) => `${file.filename}: ${file.reason}`)
                                          .join('\n')}
                                      >
                                        Context: {response.context.files.length} file
                                        {response.context.files.length === 1 ? '' : 's'} ·{' '}
                                        {response.usage?.modelCalls} model calls
                                      </span>
                                    )}
                                </span>
                                <span className="shrink-0 text-xs text-emerald-300 group-hover:text-emerald-200">
                                  Open code →
                                </span>
                              </button>

                              {response.communication?.spokenSummary && (
                                <button
                                  type="button"
                                  onClick={() => speakText(response.communication!.spokenSummary, entry.id)}
                                  className="inline-flex items-center gap-1.5 text-xs text-zinc-500 transition hover:text-zinc-200"
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                  {speakingId === entry.id ? 'Stop reading' : 'Read summary'}
                                </button>
                              )}
                            </div>
                          )}

                          {response && !response.allowed && (
                            <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-3">
                              <div className="flex items-center gap-2 text-sm font-medium text-rose-300">
                                <ShieldAlert className="h-4 w-4" />
                                This request was blocked
                              </div>
                              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-rose-200/80">
                                {response.refusal ?? response.rawCode}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-zinc-800/80 bg-zinc-950 p-3 sm:p-4">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-2.5 shadow-lg shadow-black/10 focus-within:border-zinc-700">
              {referenceAnalysis && (
                <div className="mb-2 flex items-start gap-2 rounded-xl border border-violet-500/25 bg-violet-500/5 px-3 py-2">
                  <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-300" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] font-medium text-violet-200">
                      Learning concepts from {referenceAnalysis.repository.fullName}
                    </p>
                    <p className="mt-0.5 text-[10px] leading-relaxed text-violet-200/60">
                      {referenceAnalysis.concepts.slice(0, 3).map((concept) => concept.name).join(' · ') ||
                        'No concepts extracted yet'}
                      {' · '}Only ideas are used, not copied code.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReferenceAnalysis(null)}
                    className="rounded-md p-1 text-violet-300/70 transition hover:bg-violet-500/10 hover:text-violet-100"
                    aria-label="Remove reference repository"
                    title="Remove reference repository"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <textarea
                rows={2}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => {
                  // Never submit while an IME (e.g. Japanese/Chinese input) is
                  // composing: Enter there confirms the candidate, not the message.
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submitPrompt();
                  }
                }}
                aria-label={isChatMode ? 'Message your assistant' : 'Your coding request'}
                placeholder={isChatMode ? 'Ask anything…' : 'Ask for code, a fix, or tests…'}
                className="max-h-36 min-h-[64px] w-full resize-y bg-transparent px-2 py-1 text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <label className="sr-only" htmlFor="task-mode">Task type</label>
                  <select
                    id="task-mode"
                    value={mode}
                    onChange={(event) => handleModeChange(event.target.value as ComposerMode)}
                    className="h-8 max-w-36 rounded-lg border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none transition focus:border-emerald-500"
                  >
                    {MODE_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id} className="bg-zinc-900 text-zinc-100">
                        {option.label}
                      </option>
                    ))}
                  </select>

                  {!isChatMode && (
                    <label
                      title={mode === 'generate' ? (activeFile ? `Include ${activeFile.filename} as context` : 'Include active file as context') : 'The active file is included for this task'}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-80"
                    >
                      <input
                        type="checkbox"
                        checked={useActiveContext || mode !== 'generate'}
                        disabled={mode !== 'generate'}
                        onChange={(event) => setUseActiveContext(event.target.checked)}
                        className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
                      />
                      <span>Use file</span>
                    </label>
                  )}
                </div>

                <div className="ml-auto flex items-center gap-1.5">
                  <details className="relative">
                    <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200">
                      <Settings2 className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Options</span>
                    </summary>
                    <div className="absolute bottom-full right-0 z-30 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-zinc-800 bg-zinc-900 p-4 shadow-2xl sm:w-80">
                      <p className="mb-3 text-xs font-medium text-zinc-200">Response options</p>
                      <div className="space-y-3">
                        {!isChatMode && (
                          <>
                            <label className="block space-y-1.5 text-xs text-zinc-400">
                              <span>Language</span>
                              <select
                                value={language}
                                onChange={(event) => setLanguage(event.target.value)}
                                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-200 outline-none focus:border-emerald-500"
                              >
                                {LANGUAGES.map((item) => (
                                  <option key={item} value={item} className="bg-zinc-900 text-zinc-100">
                                    {item === 'auto' ? 'Auto-detect' : item}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="block space-y-1.5 text-xs text-zinc-400">
                              <span>{isReportMode ? 'Output format (report mode)' : 'Output format'}</span>
                              <select
                                value={strictness}
                                disabled={isReportMode}
                                onChange={(event) => setStrictness(event.target.value as StrictnessMode)}
                                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-200 outline-none transition focus:border-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {STRICTNESS_OPTIONS.map((option) => (
                                  <option key={option.id} value={option.id} className="bg-zinc-900 text-zinc-100">
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="block space-y-1.5 text-xs text-zinc-400">
                              <span>Response style</span>
                              <select
                                value={communicationStyle}
                                onChange={(event) => setCommunicationStyle(event.target.value as CommunicationStyle)}
                                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-200 outline-none focus:border-emerald-500"
                              >
                                <option value="pair" className="bg-zinc-900 text-zinc-100">Pair chat</option>
                                <option value="strict" className="bg-zinc-900 text-zinc-100">Strict code</option>
                              </select>
                            </label>
                          </>
                        )}
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                          <input
                            type="checkbox"
                            checked={autoSpeak}
                            onChange={(event) => {
                              if (autoSpeak && 'speechSynthesis' in window) window.speechSynthesis.cancel();
                              setAutoSpeak(event.target.checked);
                            }}
                            className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
                          />
                          Read responses aloud
                        </label>
                      </div>
                    </div>
                  </details>

                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    aria-label={listening ? 'Stop voice input' : 'Use voice input'}
                    title={listening ? 'Stop voice input' : 'Use voice input'}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
                      listening
                        ? 'bg-rose-500/15 text-rose-300'
                        : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>

                  {loading ? (
                    <button
                      type="button"
                      onClick={handleCancelRequest}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20"
                      title="Cancel this request"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Cancel</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => submitPrompt()}
                      disabled={!prompt.trim()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Send</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
            {loading && currentStage && mode !== 'chat' && (
              <p className="mt-2 flex items-center gap-1.5 px-1 text-[11px] text-emerald-300/80">
                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                {currentStage}
              </p>
            )}
            {mode !== 'chat' && liveGuardrail && prompt.trim() && !liveGuardrail.allowed && (
              <p className="mt-2 px-1 text-[11px] text-amber-300/80">
                This may be outside the coding scope. Try asking about software or code.
              </p>
            )}
          </div>
        </section>

        <section
          className={`${
            mobileTab === 'studio' ? 'flex' : 'hidden lg:flex'
          } h-full min-h-0 min-w-0 flex-col overflow-hidden bg-zinc-950 lg:col-span-7`}
        >
          <div className="shrink-0 border-b border-zinc-800/80 bg-zinc-950">
            <div className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900">
                  <FileCode2 className="h-4 w-4 text-zinc-300" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-medium text-zinc-100">Workspace</h2>
                  {files.length > 1 ? (
                    <select
                      value={safeActiveIdx}
                      onChange={(event) => setActiveFileIdx(Number(event.target.value))}
                      aria-label="Active file"
                      className="mt-0.5 max-w-44 truncate rounded bg-transparent text-[11px] text-zinc-400 outline-none hover:text-zinc-200"
                    >
                      {files.map((file, index) => (
                        <option
                          key={`${file.filename}-${index}`}
                          value={index}
                          className="bg-zinc-900 text-zinc-100"
                        >
                          {file.filename}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-0.5 max-w-44 truncate text-[11px] text-zinc-500">
                      {activeFile?.filename ?? 'No file selected'}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                <button
                  type="button"
                  onClick={handleCopy}
                  aria-label={copied ? 'Copied code' : 'Copy code'}
                  title={copied ? 'Copied' : 'Copy code'}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  <span className="hidden md:inline">{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteFile(safeActiveIdx)}
                  disabled={files.length <= 1}
                  aria-label="Delete file"
                  title={files.length <= 1 ? 'Keep at least one file' : 'Delete file'}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 transition hover:bg-rose-500/10 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span className="hidden md:inline">Delete</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditable((value) => !value)}
                  aria-label={editable ? 'Finish editing' : 'Edit code'}
                  title={editable ? 'Finish editing' : 'Edit code'}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition ${
                    editable
                      ? 'bg-emerald-500/10 text-emerald-300'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
                  }`}
                >
                  {editable ? <Eye className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">{editable ? 'Done' : 'Edit'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleRunSandbox}
                  disabled={sandboxRunning}
                  aria-label={sandboxRunning ? 'Running code' : 'Run code'}
                  title="Run in browser sandbox"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-500 px-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span className="hidden sm:inline">{sandboxRunning ? 'Running' : 'Run'}</span>
                </button>

                <details className="relative">
                  <summary
                    aria-label="Advanced coding skills"
                    title="Advanced coding skills"
                    className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:bg-zinc-800"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="hidden sm:inline">Skills</span>
                  </summary>
                  <div className="absolute right-0 top-full z-30 mt-2 max-h-[75vh] w-64 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-1.5 shadow-2xl">
                    <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      AST Refactor (Active File)
                    </p>
                    {[
                      { label: 'Add input validation guards', prompt: 'Add runtime input validation guards', skillMode: 'refactor' as const },
                      { label: 'Wrap in try/catch error boundaries', prompt: 'Add error handling with try/catch', skillMode: 'refactor' as const },
                      { label: 'Add retry with exponential backoff', prompt: 'Add retry with exponential backoff', skillMode: 'refactor' as const },
                      { label: 'Add deadline timeout guard', prompt: 'Add timeout guard', skillMode: 'refactor' as const },
                      { label: 'Add memoization cache', prompt: 'Add memoization cache', skillMode: 'refactor' as const },
                      { label: 'Instrument execution timing', prompt: 'Add timing instrumentation', skillMode: 'refactor' as const },
                      { label: 'Generate structured JSDoc', prompt: 'Add JSDoc documentation to functions', skillMode: 'refactor' as const },
                      { label: 'Extract TypeScript interface', prompt: 'Extract interface from class', skillMode: 'refactor' as const },
                      { label: 'Promisify Node callback', prompt: 'Promisify callback function', skillMode: 'refactor' as const },
                      { label: 'Enforce deepFreeze immutability', prompt: 'Enforce immutability with deepFreeze', skillMode: 'refactor' as const },
                      {
                        label: activeFile?.language === 'python' ? 'Convert Python → TypeScript' : 'Convert JS/TS → Python',
                        prompt: activeFile?.language === 'python' ? 'Convert to TypeScript' : 'Convert to Python',
                        skillMode: 'refactor' as const,
                      },
                    ].map((skill) => (
                      <button
                        key={skill.label}
                        type="button"
                        disabled={loading}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          setMode(skill.skillMode);
                          void submitPrompt(skill.prompt, skill.skillMode);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                      >
                        <span>{skill.label}</span>
                      </button>
                    ))}

                    <div className="my-1 border-t border-zinc-800" />
                    <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Synthesize Blueprints
                    </p>
                    {[
                      { label: 'Circuit Breaker (resilience)', prompt: 'Build a TypeScript Circuit Breaker for fault tolerance' },
                      { label: 'DAG Task Scheduler (topological sort)', prompt: 'Implement topological sort for a DAG task scheduler in TypeScript' },
                      { label: 'Finite State Machine (FSM)', prompt: 'Build a typed Finite State Machine in TypeScript' },
                      { label: 'Disjoint Set (Union-Find)', prompt: 'Implement a Disjoint Set Union-Find data structure in TypeScript' },
                      { label: 'A* 2D Grid Pathfinder', prompt: 'Implement A* pathfinding on a 2D grid in TypeScript' },
                      { label: 'Bloom Filter (probabilistic set)', prompt: 'Implement a Bloom Filter in TypeScript' },
                      { label: 'Consistent Hashing Ring', prompt: 'Implement a Consistent Hashing Ring with virtual nodes in TypeScript' },
                      { label: 'Async Mutex & Semaphore', prompt: 'Implement AsyncMutex and AsyncSemaphore locks in TypeScript' },
                      { label: 'Merkle Tree & Proof Verifier', prompt: 'Implement a SHA-256 Merkle Tree and proof verifier in TypeScript' },
                      { label: 'Cron Expression Parser', prompt: 'Implement a 5-field Cron expression parser and matcher in TypeScript' },
                      { label: 'React Custom Hooks Suite', prompt: 'Create custom React hooks useDebounce and useLocalStorage in TypeScript' },
                      { label: 'Cursor Pagination Engine', prompt: 'Implement cursor pagination helper in TypeScript' },
                      { label: 'Webhook HMAC Verifier', prompt: 'Implement timing-safe HMAC webhook signature verification in TypeScript' },
                    ].map((blueprint) => (
                      <button
                        key={blueprint.label}
                        type="button"
                        disabled={loading}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          setMode('generate');
                          void submitPrompt(blueprint.prompt, 'generate');
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                      >
                        <span>{blueprint.label}</span>
                      </button>
                    ))}

                    <div className="my-1 border-t border-zinc-800" />
                    <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Audits & Tests
                    </p>
                    {[
                      { label: 'Security vulnerability audit', prompt: 'Run a security review of this code', skillMode: 'security' as const },
                      { label: 'Performance bottleneck audit', prompt: 'Run a performance review of this code', skillMode: 'performance' as const },
                      { label: 'Architecture dependency map', prompt: 'Run an architecture review of this project', skillMode: 'architecture' as const },
                      { label: 'Generate unit test suite', prompt: 'Write comprehensive unit tests for this code', skillMode: 'tests' as const },
                    ].map((audit) => (
                      <button
                        key={audit.label}
                        type="button"
                        disabled={loading}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          setMode(audit.skillMode);
                          void submitPrompt(audit.prompt, audit.skillMode);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                      >
                        <span>{audit.label}</span>
                      </button>
                    ))}
                  </div>
                </details>

                <details className="relative">
                  <summary
                    aria-label="More workspace actions"
                    title="More actions"
                    className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
                  >
                    <span className="text-lg leading-none">···</span>
                  </summary>
                  <div className="absolute right-0 top-full z-30 mt-2 w-52 rounded-xl border border-zinc-800 bg-zinc-900 p-1.5 shadow-2xl">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        openNewFileModal();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add file
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        openReferenceModal();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Lightbulb className="h-3.5 w-3.5" /> Learn from GitHub
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        setGithubModalOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <FolderGit2 className="h-3.5 w-3.5" /> Import from GitHub
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        handleLoadBuggySample();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Sparkles className="h-3.5 w-3.5" /> Load a bug-fix example
                    </button>
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      type="button"
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        handleDownload();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Download className="h-3.5 w-3.5" /> Download current file
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        downloadProjectZip(files);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Archive className="h-3.5 w-3.5" /> Export workspace as ZIP
                    </button>
                  </div>
                </details>
              </div>
            </div>

            <div className="flex items-center gap-1 overflow-x-auto border-t border-zinc-900 bg-zinc-950/80 px-3 py-1.5 sm:px-4">
              {files.map((file, index) => {
                const isActive = index === safeActiveIdx;
                return (
                  <div
                    key={`${file.filename}-${index}`}
                    className={`group inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                      isActive
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                        : 'border-transparent bg-zinc-900/60 text-zinc-400 hover:border-zinc-800 hover:bg-zinc-900 hover:text-zinc-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveFileIdx(index)}
                      className="max-w-40 truncate text-left font-mono text-[11px]"
                    >
                      {file.filename}
                    </button>
                    {files.length > 1 && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleDeleteFile(index);
                        }}
                        aria-label={`Close ${file.filename}`}
                        title={`Close ${file.filename}`}
                        className="rounded p-0.5 text-zinc-500 opacity-70 transition hover:bg-zinc-800 hover:text-rose-300 group-hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={openNewFileModal}
                aria-label="New file"
                title="New file"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {activeFile && (
              <CodeViewer
                code={activeFile.content}
                language={activeFile.language}
                editable={editable}
                issues={astAnalysis?.issues}
                onChange={updateActiveFileContent}
              />
            )}
          </div>

          <AstInspector
            analysis={astAnalysis}
            fixing={loading}
            onAutoFix={() => submitPrompt(`Fix all code issues in ${activeFile?.filename}`, 'fix')}
          />

          {sandboxOpen && (
            <div className="flex h-56 shrink-0 flex-col border-t border-zinc-800 bg-zinc-950">
              <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-4 py-2">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-300">
                  <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                  Preview & output
                  {sandboxResult && <span className="font-normal text-zinc-500">{sandboxResult.durationMs} ms</span>}
                </div>
                <button
                  type="button"
                  onClick={() => setSandboxOpen(false)}
                  aria-label="Close preview and output"
                  className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {sandboxResult?.kind === 'html' && sandboxResult.html ? (
                <div className="min-h-0 flex-1 overflow-hidden p-2">
                  <iframe
                    title="Live code preview"
                    sandbox="allow-scripts"
                    srcDoc={sandboxResult.html}
                    className="h-full w-full rounded-lg border border-zinc-800 bg-zinc-950"
                  />
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs">
                  {sandboxRunning && !sandboxResult && <p className="text-zinc-500">Running…</p>}
                  {sandboxResult?.error && (
                    <div className="whitespace-pre-wrap text-rose-400">{sandboxResult.error}</div>
                  )}
                  {sandboxResult?.logs.map((log, index) => (
                    <div
                      key={index}
                      className={`whitespace-pre-wrap py-0.5 ${
                        log.level === 'error'
                          ? 'text-rose-400'
                          : log.level === 'warn'
                            ? 'text-amber-300'
                            : 'text-emerald-300'
                      }`}
                    >
                      {log.text}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      <SettingsModal
        open={settingsOpen}
        config={providerConfig}
        defaultModels={DEFAULT_MODELS}
        onClose={() => setSettingsOpen(false)}
        onSave={setProviderConfig}
        learnedRuns={learnedRuns}
        onResetLearning={async () => {
          // Forget both the in-memory history and the browser copy, so the next
          // run starts from zero evidence instead of silently re-hydrating it.
          setLearnedRuns(0);
          safeSetItem('codeonly_learning_v1', JSON.stringify({ version: 2, samples: [], sequence: 0, parked: [] }));
          await clearLearning();
        }}
      />

      {newFileModalOpen && (
        <div
          onClick={(event) => {
            if (event.target === event.currentTarget) setNewFileModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-file-modal-title"
            className="w-full max-w-md space-y-4 rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="new-file-modal-title" className="text-sm font-semibold text-zinc-100">
                Create new file
              </h2>
              <button
                type="button"
                onClick={() => setNewFileModalOpen(false)}
                aria-label="Close new file dialog"
                className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-sm leading-relaxed text-zinc-400">
              Enter a filename with extension (for example <code className="text-zinc-200">utils.ts</code>,{' '}
              <code className="text-zinc-200">app.py</code>, or <code className="text-zinc-200">query.sql</code>).
            </p>
            <input
              type="text"
              autoFocus
              value={newFilename}
              onChange={(event) => setNewFilename(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleCreateNewFile();
                if (event.key === 'Escape') setNewFileModalOpen(false);
              }}
              placeholder="utils.ts"
              aria-label="New filename"
              className="h-10 w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 font-mono text-sm text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-emerald-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewFileModalOpen(false)}
                className="rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-300 transition hover:bg-zinc-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateNewFile}
                disabled={!newFilename.trim()}
                className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Create file
              </button>
            </div>
          </div>
        </div>
      )}

      {referenceModalOpen && (
        <div
          onClick={(event) => {
            if (event.target === event.currentTarget) setReferenceModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reference-modal-title"
            className="max-h-[90dvh] w-full max-w-xl space-y-4 overflow-y-auto rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lightbulb className="h-4 w-4 text-violet-300" />
                <h2 id="reference-modal-title" className="text-sm font-semibold text-zinc-100">
                  Learn from a public GitHub repo
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setReferenceModalOpen(false)}
                aria-label="Close reference repository analysis"
                className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-sm leading-relaxed text-zinc-400">
              The AI inspects the repo’s purpose, structure, stack, and engineering practices, then adapts
              those concepts to <span className="text-zinc-200">your own task</span>. It does not import or copy
              the repository’s source code.
            </p>
            <label className="block space-y-1.5 text-xs text-zinc-400">
              <span>Public repository</span>
              <input
                type="text"
                autoFocus
                value={referenceUrl}
                onChange={(event) => setReferenceUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void handleAnalyzeReference();
                  if (event.key === 'Escape') setReferenceModalOpen(false);
                }}
                placeholder="https://github.com/owner/repo or owner/repo"
                aria-label="Reference GitHub repository"
                className="h-10 w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-violet-500"
              />
            </label>
            <label className="block space-y-1.5 text-xs text-zinc-400">
              <span>Your own task</span>
              <textarea
                rows={3}
                value={referenceTask}
                onChange={(event) => setReferenceTask(event.target.value)}
                placeholder="Example: Build my own task manager API using the useful architectural ideas"
                aria-label="Your task for reference concepts"
                className="w-full resize-y rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-violet-500"
              />
            </label>
            {referenceError && <p className="text-sm text-rose-400">{referenceError}</p>}

            {referenceAnalysis && (
              <div className="space-y-3 rounded-xl border border-violet-500/20 bg-violet-500/5 p-3.5">
                <div>
                  <p className="text-xs font-medium text-violet-100">
                    {referenceAnalysis.repository.fullName}
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-violet-200/70">
                    {referenceAnalysis.summary}
                  </p>
                </div>
                <div className="space-y-2">
                  {referenceAnalysis.concepts.map((concept) => (
                    <div key={concept.id} className="rounded-lg border border-violet-500/10 bg-black/20 p-2.5">
                      <p className="text-xs font-medium text-zinc-100">
                        {concept.name}
                        <span className="ml-2 text-[9px] font-normal uppercase tracking-wide text-violet-300/60">
                          {concept.category}
                        </span>
                      </p>
                      <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">{concept.adaptation}</p>
                      {concept.evidence.length > 0 && (
                        <p className="mt-1 truncate text-[10px] text-zinc-600">
                          Evidence: {concept.evidence.join(', ')}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
                <p className="text-[10px] leading-relaxed text-zinc-500">
                  {referenceAnalysis.filesInspected.length} files inspected
                  {referenceAnalysis.repository.license
                    ? ` · License: ${referenceAnalysis.repository.license}`
                    : ' · No license reported; do not copy code'}
                  {referenceAnalysis.warnings.length > 0
                    ? ` · ${referenceAnalysis.warnings.join(' ')}`
                    : ''}
                </p>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setReferenceModalOpen(false)}
                className="rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-300 transition hover:bg-zinc-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAnalyzeReference()}
                disabled={referenceAnalyzing || !referenceUrl.trim()}
                className="rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-xs font-medium text-violet-200 transition hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {referenceAnalyzing ? 'Inspecting…' : referenceAnalysis ? 'Inspect again' : 'Analyze concepts'}
              </button>
              {referenceAnalysis && (
                <button
                  type="button"
                  onClick={handleUseReference}
                  className="rounded-lg bg-violet-400 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-violet-300"
                >
                  Use concepts in my task
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {githubModalOpen && (
        <div
          onClick={(event) => {
            if (event.target === event.currentTarget) setGithubModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="github-modal-title"
            className="w-full max-w-md space-y-4 rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="github-modal-title" className="text-sm font-semibold text-zinc-100">
                Import code from GitHub
              </h2>
              <button
                type="button"
                onClick={() => setGithubModalOpen(false)}
                aria-label="Close GitHub import"
                className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-sm leading-relaxed text-zinc-400">
              Paste a public repository or file URL, or use the short format <code className="text-zinc-200">owner/repo</code>.
            </p>
            <input
              type="text"
              autoFocus
              value={githubUrl}
              onChange={(event) => setGithubUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleImportGitHub();
                if (event.key === 'Escape') setGithubModalOpen(false);
              }}
              placeholder="https://github.com/owner/repo"
              aria-label="GitHub repository URL"
              className="h-10 w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-emerald-500"
            />
            {githubError && <p className="text-sm text-rose-400">{githubError}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGithubModalOpen(false)}
                className="rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-300 transition hover:bg-zinc-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportGitHub}
                disabled={githubImporting || !githubUrl.trim()}
                className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {githubImporting ? 'Importing…' : 'Import files'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
