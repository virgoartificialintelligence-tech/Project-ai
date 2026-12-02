import { useEffect } from 'react';
import { X, Cpu, KeyRound } from 'lucide-react';
import type { ProviderType } from '../../../src/core/types';

export interface ProviderConfig {
  provider: ProviderType;
  model: string;
  apiKey: string;
  baseUrl: string;
}

interface SettingsModalProps {
  open: boolean;
  config: ProviderConfig;
  defaultModels: Record<ProviderType, string>;
  onClose: () => void;
  onSave: (next: ProviderConfig) => void;
  /**
   * Forgets everything the agent has learned from past runs. Optional so the
   * modal still works where there is no learning store.
   */
  onResetLearning?: () => void;
  /** How many runs have been recorded, shown to make the reset understandable. */
  learnedRuns?: number;
}

const PROVIDER_INFO: Array<{ id: ProviderType; label: string; desc: string; needsKey: boolean }> = [
  { id: 'local', label: 'Built-in (offline)', desc: 'Chat answers offline without a key; code generation and analysis run locally', needsKey: false },
  { id: 'free', label: 'Free (no key)', desc: 'General chat through a shared keyless endpoint — no sign-up, rate-limited', needsKey: false },
  { id: 'openai', label: 'OpenAI', desc: 'General chat and coding via the OpenAI API', needsKey: true },
  { id: 'anthropic', label: 'Anthropic', desc: 'General chat and coding via the Anthropic API', needsKey: true },
  { id: 'gemini', label: 'Google Gemini', desc: 'General chat and coding via Google AI', needsKey: true },
  { id: 'ollama', label: 'Ollama (Local LLM)', desc: 'Use a general-purpose or coding model running locally', needsKey: false },
  { id: 'openai-compatible', label: 'OpenAI-Compatible', desc: 'Custom chat endpoint: OpenRouter, vLLM, LM Studio, etc.', needsKey: true },
];

export function SettingsModal({
  open,
  config,
  defaultModels,
  onClose,
  onSave,
  onResetLearning,
  learnedRuns = 0,
}: SettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selectedMeta = PROVIDER_INFO.find((p) => p.id === config.provider) ?? PROVIDER_INFO[0];

  return (
    <div
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4 w-4 text-emerald-400" />
            <h2 id="settings-modal-title" className="text-sm font-semibold tracking-tight text-zinc-100">
              Model settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close model settings"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {PROVIDER_INFO.map((item) => {
              const active = config.provider === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    onSave({
                      ...config,
                      provider: item.id,
                      model: defaultModels[item.id] ?? '',
                    })
                  }
                  className={`rounded-xl border p-3 text-left transition ${
                    active
                      ? 'border-emerald-500/60 bg-emerald-500/10 text-zinc-100'
                      : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <div className="text-xs font-semibold">{item.label}</div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500">{item.desc}</div>
                </button>
              );
            })}
          </div>

          <div className="space-y-3 pt-1">
            <div>
              <label className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                Model ID
              </label>
              <input
                type="text"
                value={config.model}
                onChange={(e) => onSave({ ...config, model: e.target.value })}
                placeholder={defaultModels[config.provider]}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {config.provider === 'free' && (
              <p className="text-[10px] leading-relaxed text-zinc-500">
                Your message goes to a public endpoint (text.pollinations.ai) run by Pollinations AI, not to us or to
                a paid provider. It allows one request at a time per network and a daily cap, so it can occasionally
                answer with a rate-limit notice. Avoid sending anything confidential.
              </p>
            )}

            {config.provider === 'local' && (
              <p className="text-[10px] leading-relaxed text-zinc-500">
                Fully offline: nothing leaves this device. Chat answers arithmetic, conversions, dates, text
                questions, pasted code and a fixed reference of technical topics, and states plainly when a
                question needs a full language model.
              </p>
            )}

            {selectedMeta.needsKey && (
              <div>
                <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                  <KeyRound className="h-3 w-3 text-emerald-400" />
                  API Key (stored locally in browser)
                </label>
                <input
                  type="password"
                  value={config.apiKey}
                  onChange={(e) => onSave({ ...config, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
                <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-500">
                  This build runs entirely in your browser, so the key is sent straight from here to
                  the provider and never passes through a server we control. Use a scoped or
                  disposable key — do not paste a key with billing access you would not share.
                </p>
              </div>
            )}

            {(config.provider === 'ollama' || config.provider === 'openai-compatible') && (
              <div>
                <label className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                  Base URL
                </label>
                <input
                  type="text"
                  value={config.baseUrl}
                  onChange={(e) => onSave({ ...config, baseUrl: e.target.value })}
                  placeholder={
                    config.provider === 'ollama'
                      ? 'http://127.0.0.1:11434'
                      : 'https://api.openai.com/v1'
                  }
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}
          </div>

          {onResetLearning && (
            <div className="mt-4 border-t border-zinc-800/70 pt-4">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-200">Learned behaviour</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                    {learnedRuns > 0
                      ? `${learnedRuns} run${learnedRuns === 1 ? '' : 's'} recorded. Adaptations are judged on those outcomes and live only in this browser.`
                      : 'Nothing learned yet — adaptations are derived from your runs, not pre-programmed.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onResetLearning}
                  disabled={learnedRuns === 0}
                  className="shrink-0 rounded-lg border border-zinc-700 px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-rose-500/60 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-zinc-700 disabled:hover:text-zinc-300"
                >
                  Forget
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-900/40 px-5 py-3.5">
          <span className="max-w-xs text-[11px] leading-relaxed text-zinc-500">
            Nothing here is required: the built-in engine answers chat offline and writes code with no key. Add a
            key only for open-ended conversation or cloud code generation.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
