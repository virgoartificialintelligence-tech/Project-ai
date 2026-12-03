import {
  AlertCircle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Loader2,
  MessageSquare,
  Play,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import type { AgentStep, AgentToolType } from '../agentRunner';

const TOOL_META: Record<AgentToolType, { label: string; color: string; Icon: typeof Brain }> = {
  plan: { label: 'PLAN', color: 'text-violet-400 bg-violet-500/10 border-violet-500/20', Icon: Brain },
  context: { label: 'CONTEXT', color: 'text-sky-400 bg-sky-500/10 border-sky-500/20', Icon: Search },
  codegen: { label: 'CODEGEN', color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', Icon: Code2 },
  verify: { label: 'VERIFY', color: 'text-amber-400 bg-amber-500/10 border-amber-500/20', Icon: ShieldCheck },
  sandbox: { label: 'SANDBOX', color: 'text-cyan-400 bg-cyan-500/10 border-cyan-500/20', Icon: Play },
  repair: { label: 'REPAIR', color: 'text-rose-400 bg-rose-500/10 border-rose-500/20', Icon: Wrench },
  chat: { label: 'CHAT', color: 'text-indigo-400 bg-indigo-500/10 border-indigo-500/20', Icon: MessageSquare },
};

export function AgentTimeline({
  steps,
  isRunning,
}: {
  steps: AgentStep[];
  isRunning?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

  if (steps.length === 0) return null;

  const doneCount = steps.filter((s) => s.status === 'done').length;
  const errorCount = steps.filter((s) => s.status === 'error').length;

  const toggleStep = (id: string) => {
    setExpandedSteps((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 overflow-hidden">
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900/60 transition-colors"
      >
        <div className="flex items-center gap-2">
          {isRunning ? (
            <Loader2 className="w-3.5 h-3.5 text-emerald-400 animate-spin" />
          ) : errorCount > 0 ? (
            <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          )}
          <span>
            {isRunning
              ? `Agent working… (${doneCount}/${steps.length} steps)`
              : `Agent trace · ${steps.length} step${steps.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <div className="flex items-center gap-2 text-zinc-500">
          {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </div>
      </button>

      {!collapsed && (
        <div className="border-t border-zinc-800/70 divide-y divide-zinc-800/50">
          {steps.map((step) => {
            const meta = TOOL_META[step.tool] ?? TOOL_META.plan;
            const Icon = meta.Icon;
            const hasDetails = Boolean((step.logs && step.logs.length > 0) || (step.files && step.files.length > 0));
            const isOpen = Boolean(expandedSteps[step.id]);

            return (
              <div key={step.id} className="px-3.5 py-2 text-xs">
                <div
                  className={`flex items-center justify-between gap-2 ${hasDetails ? 'cursor-pointer' : ''}`}
                  onClick={() => hasDetails && toggleStep(step.id)}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {step.status === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
                    ) : step.status === 'error' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500/80 shrink-0" />
                    )}

                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold tracking-wide shrink-0 ${meta.color}`}
                    >
                      <Icon className="w-2.5 h-2.5" />
                      {meta.label}
                    </span>

                    <span className="text-zinc-200 font-medium truncate">{step.title}</span>
                    {step.detail && (
                      <span className="text-zinc-500 truncate hidden sm:inline">— {step.detail}</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 text-[11px] text-zinc-500">
                    {typeof step.durationMs === 'number' && <span>{step.durationMs}ms</span>}
                    {hasDetails &&
                      (isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />)}
                  </div>
                </div>

                {step.detail && (
                  <div className="text-zinc-500 mt-0.5 pl-5 sm:hidden">{step.detail}</div>
                )}

                {isOpen && hasDetails && (
                  <div className="mt-2 ml-5 space-y-1.5">
                    {step.files && step.files.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {step.files.map((f) => (
                          <span
                            key={f}
                            className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 font-mono"
                          >
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                    {step.logs && step.logs.length > 0 && (
                      <pre className="p-2 rounded bg-zinc-900/90 border border-zinc-800/80 text-[11px] text-zinc-300 font-mono overflow-x-auto whitespace-pre-wrap">
                        {step.logs.join('\n')}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
