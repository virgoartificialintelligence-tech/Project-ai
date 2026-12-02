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
  FlaskConical,
  FolderGit2,
  MessageSquare,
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
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CodeAnalysis } from '../../src/core/analyzer';
import type {
  CommunicationStyle,
  GeneratedFile,
  GenerateResponse,
  GuardrailResult,
  ProviderType,
  StrictnessMode,
  TaskMode,
} from '../../src/core/types';
import { AstInspector } from './components/AstInspector';
import { CodeViewer } from './components/CodeViewer';
import { type ProviderConfig, SettingsModal } from './components/SettingsModal';
import { runInBrowserSandbox, type SandboxExecutionResult } from './sandboxRunner';
import { downloadProjectZip } from './zipExport';

interface StreamEntry {
  id: string;
  prompt: string;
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
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
  gemini: 'gemini-2.0-flash',
  ollama: 'qwen2.5-coder:7b',
  'openai-compatible': 'gpt-4o-mini',
};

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

const QUICK_PROMPTS: Array<{ label: string; prompt: string; mode?: TaskMode; isGuardrailTest?: boolean }> = [
  { label: 'BankAccount Class (TS)', prompt: 'Create a BankAccount class in TypeScript with deposit, withdraw, and getBalance' },
  { label: 'WebSocket Chat (TS)', prompt: 'Build a WebSocket chat server and client in TypeScript' },
  { label: 'SQL Schema (E-Commerce)', prompt: 'Create a SQL schema for users, orders, and products' },
  { label: 'REST API for Books', prompt: 'Build an Express REST API for books' },
  { label: 'PR Description', prompt: 'Write a PR description for this code', mode: 'comms' },
  { label: 'React Component (TSX)', prompt: 'Create an interactive React task checklist component' },
  { label: 'Test Guardrail: Joke', prompt: 'Tell me a funny joke about cats', isGuardrailTest: true },
];

const MODE_OPTIONS: Array<{ id: TaskMode; label: string }> = [
  { id: 'generate', label: 'Generate' },
  { id: 'fix', label: 'Fix' },
  { id: 'refactor', label: 'Refactor' },
  { id: 'tests', label: 'Tests' },
  { id: 'explain', label: 'Annotate' },
  { id: 'audit', label: 'Audit' },
  { id: 'comms', label: 'Comms' },
];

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
      '// CODEONLY // AI — STRICT SOFTWARE ENGINEERING ENGINE',
      '// Non-coding queries (chat, trivia, prose) are strictly rejected.',
      '',
      'export function status(): { mode: string; proseAllowed: boolean } {',
      '  return { mode: "STRICT_CODE_ONLY", proseAllowed: false };',
      '}',
      '',
      'console.log(status());',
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
  mode: TaskMode;
  strictness: StrictnessMode;
  communicationStyle: CommunicationStyle;
} | null {
  try {
    const raw = localStorage.getItem('codeonly_session_v1');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.files) && parsed.files.length > 0) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function loadSavedProviderConfig(): ProviderConfig {
  try {
    const raw = localStorage.getItem('codeonly_provider_config');
    if (raw) return JSON.parse(raw) as ProviderConfig;
  } catch {
    // ignore storage errors
  }
  return {
    provider: 'local',
    model: DEFAULT_MODELS.local,
    apiKey: '',
    baseUrl: '',
  };
}

export function App() {
  const savedSession = useRef(loadSavedSession()).current;
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<TaskMode>(savedSession?.mode ?? 'generate');
  const [strictness, setStrictness] = useState<StrictnessMode>(savedSession?.strictness ?? 'pure');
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

  const [stream, setStream] = useState<StreamEntry[]>(savedSession?.stream ?? []);
  const [loading, setLoading] = useState(false);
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

  const streamEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem('codeonly_provider_config', JSON.stringify(providerConfig));
    } catch {
      // ignore
    }
  }, [providerConfig]);

  useEffect(() => {
    try {
      localStorage.setItem(
        'codeonly_session_v1',
        JSON.stringify({
          files,
          activeFileIdx,
          stream: stream.slice(-20),
          mode,
          strictness,
          communicationStyle,
        })
      );
    } catch {
      // ignore quota errors
    }
  }, [files, activeFileIdx, stream, mode, strictness, communicationStyle]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [stream]);

  const activeFile = files[activeFileIdx] ?? files[0];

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
      alert('Voice dictation requires a browser supporting the Web Speech API (Chrome, Edge, or Safari).');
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
    if (!trimmed) {
      setLiveGuardrail(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/guardrail', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: trimmed,
            activeCode: useActiveContext || mode !== 'generate' ? activeFile?.content : undefined,
            explicitMode: mode,
            explicitLanguage: language,
          }),
        });
        if (res.ok) {
          setLiveGuardrail((await res.json()) as GuardrailResult);
        }
      } catch {
        // ignore transient network errors
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [prompt, mode, language, useActiveContext, activeFile?.content]);

  // Live AST inspection on active file
  useEffect(() => {
    if (!activeFile || ['diff', 'json', 'markdown', 'md', 'text', 'txt'].includes(activeFile.language)) {
      setAstAnalysis(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: activeFile.content,
            language: activeFile.language,
            filename: activeFile.filename,
            projectFiles: files,
          }),
        });
        if (res.ok) {
          setAstAnalysis((await res.json()) as CodeAnalysis);
        }
      } catch {
        // ignore
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [activeFile?.content, activeFile?.language, activeFile?.filename, files]);

  const handleModeChange = (nextMode: TaskMode) => {
    setMode(nextMode);
    if (nextMode !== 'generate') {
      setUseActiveContext(true);
    }
  };

  const submitPrompt = async (overridePrompt?: string, overrideMode?: TaskMode) => {
    const text = (overridePrompt ?? prompt).trim();
    if (!text || loading) return;

    const effectiveMode = overrideMode ?? mode;
    const entryId = crypto.randomUUID();
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    if (!overridePrompt) setPrompt('');
    setLoading(true);
    setStream((prev) => [...prev, { id: entryId, prompt: text, timestamp: time }]);

    try {
      const history = stream
        .filter((e) => e.response?.allowed)
        .slice(-4)
        .flatMap((e) => [
          { role: 'user' as const, content: e.prompt },
          { role: 'assistant' as const, content: e.response!.rawCode },
        ]);

      const shouldIncludeCode = useActiveContext || effectiveMode !== 'generate';

      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          mode: effectiveMode,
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
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }

      const response = data as GenerateResponse;
      setStream((prev) =>
        prev.map((item) => (item.id === entryId ? { ...item, response } : item))
      );

      if (response.allowed && response.files.length > 0) {
        setFiles(response.files);
        setActiveFileIdx(0);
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
      const message = err instanceof Error ? err.message : 'Request failed';
      setStream((prev) =>
        prev.map((item) => (item.id === entryId ? { ...item, error: message } : item))
      );
    } finally {
      setLoading(false);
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
    try {
      const result = await runInBrowserSandbox(activeFile.content, activeFile.language, files);
      setSandboxResult(result);
    } finally {
      setSandboxRunning(false);
    }
  };

  const handleAddFile = () => {
    const rawName = window.prompt('New filename (e.g., utils.ts, query.sql, app.py):', `file${files.length + 1}.ts`);
    if (!rawName || !rawName.trim()) return;
    const filename = rawName.trim();
    const lang = inferLanguageFromFilename(filename);
    setFiles((prev) => [...prev, { filename, language: lang, content: '' }]);
    setActiveFileIdx(files.length);
    setEditable(true);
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
      const res = await fetch('/api/import-github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: githubUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      if (Array.isArray(data.files) && data.files.length > 0) {
        setFiles(data.files as GeneratedFile[]);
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
      prev.map((f, idx) => (idx === activeFileIdx ? { ...f, content: nextContent } : f))
    );
  };

  const allowedCount = stream.filter((s) => s.response?.allowed).length;
  const blockedCount = stream.filter((s) => s.response && !s.response.allowed).length;
  const strippedCount = stream.reduce(
    (acc, s) => acc + (s.response?.metrics.proseStrippedLines ?? 0),
    0
  );

  return (
    <div className="flex flex-col h-screen bg-zinc-950 text-zinc-100 overflow-hidden">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center shrink-0">
            <Code2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold tracking-tight font-mono">CODEONLY // AI</span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {communicationStyle === 'pair' ? 'PAIR + STRICT' : 'STRICT'}
              </span>
            </div>
            <p className="hidden sm:block text-[11px] text-zinc-500">
              AST-analyzed coding engine with Pair Chat, Voice I/O, Dev Comms & non-coding guardrail.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center bg-zinc-900 border border-zinc-800 rounded-lg p-0.5 overflow-x-auto max-w-full">
            {MODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handleModeChange(m.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition ${
                  mode === m.id
                    ? 'bg-emerald-500 text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center bg-zinc-900 border border-zinc-800 rounded-lg p-0.5">
            <button
              type="button"
              onClick={() => setCommunicationStyle('pair')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition ${
                communicationStyle === 'pair'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Pair Programmer mode: explains tradeoffs, asks clarifying questions, and writes code"
            >
              <MessageSquare className="w-3 h-3" />
              Pair Chat
            </button>
            <button
              type="button"
              onClick={() => setCommunicationStyle('strict')}
              className={`px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition ${
                communicationStyle === 'strict'
                  ? 'bg-zinc-800 text-emerald-300 border border-emerald-500/30'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Pure code output with zero prose"
            >
              Strict Code
            </button>
          </div>

          <div className="hidden xl:flex items-center bg-zinc-900 border border-zinc-800 rounded-lg p-0.5">
            {STRICTNESS_OPTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStrictness(s.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition ${
                  strictness === s.id
                    ? 'bg-zinc-800 text-emerald-300 border border-emerald-500/30'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            aria-label="Target language"
            className="px-2 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] font-mono text-zinc-200 focus:outline-none focus:border-emerald-500"
          >
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l === 'auto' ? 'lang: auto' : l}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              if (autoSpeak && 'speechSynthesis' in window) window.speechSynthesis.cancel();
              setAutoSpeak((v) => !v);
            }}
            className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-mono transition ${
              autoSpeak
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-400'
            }`}
            title="Toggle automatic voice readout"
          >
            {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-200 transition"
          >
            <Settings2 className="w-3.5 h-3.5 text-emerald-400" />
            <span>{providerConfig.provider}</span>
          </button>
        </div>
      </header>

      {/* Mobile Tab Switcher */}
      <div className="lg:hidden grid grid-cols-2 border-b border-zinc-800 bg-zinc-900/50 text-xs font-mono">
        <button
          type="button"
          onClick={() => setMobileTab('terminal')}
          className={`py-2 flex items-center justify-center gap-1.5 border-b-2 transition ${
            mobileTab === 'terminal'
              ? 'border-emerald-400 text-emerald-300 bg-zinc-900'
              : 'border-transparent text-zinc-400'
          }`}
        >
          <Terminal className="w-3.5 h-3.5" />
          Terminal ({stream.length})
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('studio')}
          className={`py-2 flex items-center justify-center gap-1.5 border-b-2 transition ${
            mobileTab === 'studio'
              ? 'border-emerald-400 text-emerald-300 bg-zinc-900'
              : 'border-transparent text-zinc-400'
          }`}
        >
          <FileCode2 className="w-3.5 h-3.5" />
          Code Studio ({files.length})
        </button>
      </div>

      {/* Main Split Workspace */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
        {/* Left Pane: Prompt & Guardrail Stream */}
        <section
          className={`${
            mobileTab === 'terminal' ? 'flex' : 'hidden lg:flex'
          } lg:col-span-5 flex-col lg:border-r border-zinc-800/80 min-h-0 bg-zinc-950`}
        >
          <div className="px-3.5 py-2.5 border-b border-zinc-900 bg-zinc-900/20">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                Blueprints, Comms & Guardrail Test
              </span>
              {stream.length > 0 && (
                <button
                  type="button"
                  onClick={() => setStream([])}
                  className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-300"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp.label}
                  type="button"
                  onClick={() => submitPrompt(qp.prompt, qp.mode ?? 'generate')}
                  disabled={loading}
                  className={`px-2 py-1 rounded-md text-[11px] font-mono border transition ${
                    qp.isGuardrailTest
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                      : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-200'
                  }`}
                >
                  {qp.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {stream.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
                <Terminal className="w-9 h-9 text-zinc-700 mb-2.5" />
                <h2 className="text-sm font-semibold text-zinc-200">
                  Coding-Only & Pair Communication Terminal
                </h2>
                <p className="text-xs text-zinc-500 max-w-sm mt-1.5 leading-relaxed">
                  Type or speak a coding prompt. In <strong>Pair Chat</strong> mode, CodeOnly AI
                  explains engineering tradeoffs and asks smart clarifying questions when needed
                  while keeping generated files clean.
                </p>
              </div>
            ) : (
              stream.map((entry) => {
                const res = entry.response;
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden"
                  >
                    <div className="px-3.5 py-2.5 border-b border-zinc-800/70 flex items-start justify-between gap-2">
                      <div className="text-xs font-mono text-zinc-100 whitespace-pre-wrap">
                        <span className="text-emerald-400 mr-1.5">$</span>
                        {entry.prompt}
                      </div>
                      <span className="text-[10px] font-mono text-zinc-600 shrink-0">
                        {entry.timestamp}
                      </span>
                    </div>

                    {!res && !entry.error && (
                      <div className="px-3.5 py-2.5 text-xs font-mono text-zinc-400 animate-pulse">
                        Evaluating guardrail & synthesizing code...
                      </div>
                    )}

                    {entry.error && (
                      <div className="px-3.5 py-2.5 text-xs font-mono text-rose-300 bg-rose-950/30 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{entry.error}</span>
                      </div>
                    )}

                    {res && res.allowed && (
                      <div className="px-3.5 py-2.5 space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-mono font-semibold">
                            <ShieldCheck className="w-3 h-3" />
                            ALLOWED
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px] font-mono">
                            {res.guardrail.category}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px] font-mono">
                            {res.primaryLanguage}
                          </span>
                          {res.analysis && (
                            <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-emerald-300 text-[10px] font-mono">
                              Grade {res.analysis.maintainabilityGrade} · C={res.analysis.totalComplexity}
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[10px] font-mono">
                            {res.metrics.linesGenerated}L · {res.metrics.durationMs}ms
                          </span>
                          {res.communication?.spokenSummary && (
                            <button
                              type="button"
                              onClick={() => speakText(res.communication!.spokenSummary, entry.id)}
                              className={`ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono border transition ${
                                speakingId === entry.id
                                  ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                              }`}
                              title="Read summary aloud"
                            >
                              <Volume2 className="w-3 h-3" />
                              {speakingId === entry.id ? 'Stop' : 'Speak'}
                            </button>
                          )}
                        </div>

                        {res.communication && res.communication.style === 'pair' && (
                          <div className="rounded-lg bg-cyan-950/20 border border-cyan-500/25 px-2.5 py-2 space-y-2">
                            <div className="text-[11px] text-cyan-100/90 leading-relaxed">
                              {res.communication.message}
                            </div>
                            {res.communication.clarification && (
                              <div className="space-y-1.5 pt-1 border-t border-cyan-500/20">
                                <div className="text-[11px] font-medium text-cyan-300">
                                  {res.communication.clarification.question}
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {res.communication.clarification.suggestions.map((sug) => (
                                    <button
                                      key={sug}
                                      type="button"
                                      onClick={() => submitPrompt(sug, 'generate')}
                                      disabled={loading}
                                      className="px-2 py-1 rounded bg-cyan-500/10 hover:bg-cyan-500/25 border border-cyan-500/30 text-[10px] font-mono text-cyan-200 transition text-left"
                                    >
                                      {sug}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {res.intelligence && (
                          <div className="text-[10px] font-mono text-zinc-400 bg-zinc-950/60 border border-zinc-800/70 rounded-md px-2 py-1 space-y-0.5">
                            <div className="text-emerald-300/90">
                              INTENT: {res.intelligence.intent}
                              {res.intelligence.healedIssues > 0 && (
                                <span className="ml-2 text-amber-300">
                                  · Self-Healed {res.intelligence.healedIssues} issue(s)
                                </span>
                              )}
                            </div>
                            <div className="text-zinc-500 truncate">
                              {res.intelligence.steps.join(' → ')}
                            </div>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setFiles(res.files);
                            setActiveFileIdx(0);
                            setMobileTab('studio');
                          }}
                          className="text-[11px] font-mono text-zinc-400 hover:text-emerald-300 transition text-left"
                        >
                          Opened {res.files.map((f) => f.filename).join(', ')} in Code Studio →
                        </button>
                      </div>
                    )}

                    {res && !res.allowed && (
                      <div className="px-3.5 py-2.5 bg-rose-950/20 space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-mono font-semibold">
                            <ShieldAlert className="w-3 h-3" />
                            BLOCKED · {res.guardrail.category.toUpperCase()}
                          </span>
                        </div>
                        <pre className="text-[11px] font-mono text-rose-300/90 whitespace-pre-wrap leading-relaxed">
                          {res.rawCode}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={streamEndRef} />
          </div>

          <div className="p-3 border-t border-zinc-800/80 bg-zinc-900/30 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <label className="inline-flex items-center gap-1.5 text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={useActiveContext}
                  onChange={(e) => setUseActiveContext(e.target.checked)}
                  className="rounded border-zinc-700 bg-zinc-900 accent-emerald-500"
                />
                <span>Use {activeFile?.filename}</span>
              </label>

              {liveGuardrail && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[10px] border ${
                    liveGuardrail.allowed
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  }`}
                >
                  {liveGuardrail.allowed ? (
                    <>
                      <ShieldCheck className="w-3 h-3" />
                      {liveGuardrail.category} · {liveGuardrail.detectedLanguage}
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="w-3 h-3" />
                      NON_CODING_BLOCKED
                    </>
                  )}
                </span>
              )}

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => submitPrompt(`Fix bugs in ${activeFile?.filename}`, 'fix')}
                  disabled={loading}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono transition"
                >
                  <Wrench className="w-3 h-3 text-amber-400" />
                  Fix
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt('Add error handling with try/catch', 'refactor')}
                  disabled={loading}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono transition"
                >
                  +Try/Catch
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt('Add memoization cache', 'refactor')}
                  disabled={loading}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono transition"
                >
                  +Memoize
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt('Convert to Python', 'refactor')}
                  disabled={loading}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono transition"
                >
                  →Py
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt(`Write unit tests for ${activeFile?.filename}`, 'tests')}
                  disabled={loading}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono transition"
                >
                  <FlaskConical className="w-3 h-3 text-cyan-400" />
                  Tests
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt(`Write a PR description for ${activeFile?.filename}`, 'comms')}
                  disabled={loading}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-cyan-300 font-mono transition"
                >
                  PR Desc
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt(`Generate a conventional commit message for ${activeFile?.filename}`, 'comms')}
                  disabled={loading}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-cyan-300 font-mono transition"
                >
                  Commit
                </button>
                <button
                  type="button"
                  onClick={() => submitPrompt(`Write a Slack status update for ${activeFile?.filename}`, 'comms')}
                  disabled={loading}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-cyan-300 font-mono transition"
                >
                  Slack
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <textarea
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitPrompt();
                  }
                }}
                placeholder="Type or click Mic to speak a coding, debug, comms, or test prompt..."
                className="flex-1 resize-none rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={toggleVoiceInput}
                title={listening ? 'Stop voice dictation' : 'Speak prompt (Voice Input)'}
                className={`px-2.5 rounded-xl border text-xs inline-flex items-center justify-center transition ${
                  listening
                    ? 'bg-rose-500/20 border-rose-500/50 text-rose-300 animate-pulse'
                    : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => submitPrompt()}
                disabled={loading || !prompt.trim()}
                className="px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 transition"
              >
                <Send className="w-3.5 h-3.5" />
                Run
              </button>
            </div>
          </div>
        </section>

        {/* Right Pane: Code Studio, AST Inspector & Sandbox Runner */}
        <section
          className={`${
            mobileTab === 'studio' ? 'flex' : 'hidden lg:flex'
          } lg:col-span-7 flex-col min-h-0 bg-zinc-950`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-zinc-800/80 bg-zinc-900/30">
            <div className="flex items-center gap-1 overflow-x-auto">
              {files.map((f, idx) => (
                <div
                  key={`${f.filename}-${idx}`}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-mono whitespace-nowrap transition ${
                    idx === activeFileIdx
                      ? 'bg-zinc-800 text-emerald-300 border border-zinc-700'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveFileIdx(idx)}
                    className="inline-flex items-center gap-1.5"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>{f.filename}</span>
                  </button>
                  {files.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteFile(idx)}
                      className="text-zinc-500 hover:text-rose-400 ml-0.5"
                      title={`Close ${f.filename}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={handleAddFile}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-mono text-zinc-400 hover:text-emerald-300 hover:bg-zinc-900 transition"
                title="Add new file"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setGithubModalOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-cyan-300 transition"
                title="Import public GitHub repo or file"
              >
                <FolderGit2 className="w-3 h-3" />
                GitHub
              </button>
              <button
                type="button"
                onClick={handleLoadBuggySample}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-amber-300 transition"
              >
                <Sparkles className="w-3 h-3" />
                Buggy Sample
              </button>
              <button
                type="button"
                onClick={() => setEditable((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-mono transition ${
                  editable
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
                }`}
              >
                {editable ? <Eye className="w-3 h-3" /> : <Edit3 className="w-3 h-3" />}
                {editable ? 'View' : 'Edit'}
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 transition"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 transition"
                title="Download active file"
              >
                <Download className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => downloadProjectZip(files)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 transition"
                title="Export workspace as ZIP"
              >
                <Archive className="w-3 h-3" />
                ZIP
              </button>
              <button
                type="button"
                onClick={handleRunSandbox}
                disabled={sandboxRunning}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-[11px] font-mono font-bold transition"
              >
                <Play className="w-3 h-3 fill-current" />
                {sandboxRunning ? 'Running...' : 'Run Sandbox'}
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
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
            onAutoFix={() => submitPrompt(`Fix all AST issues in ${activeFile?.filename}`, 'fix')}
          />

          {sandboxOpen && (
            <div className="h-56 border-t border-zinc-800 bg-zinc-900/50 flex flex-col">
              <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-zinc-800 bg-zinc-900">
                <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-300">
                  <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                  <span>SANDBOX OUTPUT</span>
                  {sandboxResult && (
                    <span className="text-zinc-500">({sandboxResult.durationMs}ms)</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSandboxOpen(false)}
                  className="text-[11px] font-mono text-zinc-500 hover:text-zinc-200"
                >
                  Close
                </button>
              </div>
              <div className="flex-1 overflow-auto p-3 font-mono text-xs">
                {sandboxResult?.kind === 'html' && sandboxResult.html && (
                  <iframe
                    title="Live Sandbox Preview"
                    sandbox="allow-scripts"
                    srcDoc={sandboxResult.html}
                    className="w-full h-full rounded-lg border border-zinc-800 bg-zinc-950"
                  />
                )}
                {sandboxResult?.error && (
                  <div className="text-rose-400 whitespace-pre-wrap">{sandboxResult.error}</div>
                )}
                {sandboxResult?.logs.map((log, i) => (
                  <div
                    key={i}
                    className={`py-0.5 whitespace-pre-wrap ${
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
            </div>
          )}
        </section>
      </main>

      {/* Bottom Telemetry Bar */}
      <footer className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 border-t border-zinc-800/80 bg-zinc-950 text-[11px] font-mono text-zinc-500">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            ENGINE: <strong className="text-zinc-300">{providerConfig.provider}</strong>
          </span>
          <span>
            ALLOWED: <strong className="text-emerald-400">{allowedCount}</strong>
          </span>
          <span>
            BLOCKED: <strong className="text-rose-400">{blockedCount}</strong>
          </span>
          <span>
            PROSE_STRIPPED: <strong className="text-zinc-300">{strippedCount}L</strong>
          </span>
        </div>
        <div className="hidden sm:block">
          CLI: <code className="text-zinc-300">npm run cli -- "write dijkstra in python"</code>
        </div>
      </footer>

      <SettingsModal
        open={settingsOpen}
        config={providerConfig}
        defaultModels={DEFAULT_MODELS}
        onClose={() => setSettingsOpen(false)}
        onSave={setProviderConfig}
      />

      {githubModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-mono font-semibold text-zinc-100">
                <FolderGit2 className="w-4 h-4 text-cyan-400" />
                <span>Import from Public GitHub</span>
              </div>
              <button
                type="button"
                onClick={() => setGithubModalOpen(false)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Paste a public repository URL (e.g. <code className="text-zinc-200">owner/repo</code> or{' '}
              <code className="text-zinc-200">https://github.com/owner/repo</code>) or a single file URL to load into Code Studio.
            </p>
            <input
              type="text"
              value={githubUrl}
              onChange={(e) => setGithubUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleImportGitHub();
              }}
              placeholder="https://github.com/owner/repo"
              className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none focus:border-cyan-500"
            />
            {githubError && (
              <div className="text-xs font-mono text-rose-400">{githubError}</div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGithubModalOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportGitHub}
                disabled={githubImporting || !githubUrl.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-zinc-950 text-xs font-mono font-bold"
              >
                {githubImporting ? 'Importing...' : 'Import Files'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
export default App;
