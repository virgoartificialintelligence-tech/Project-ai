import { Activity, AlertCircle, AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, ShieldAlert, Wrench } from 'lucide-react';
import { useState } from 'react';
import type { CodeAnalysis } from '../../../src/core/analyzer';

interface AstInspectorProps {
  analysis: CodeAnalysis | null;
  onAutoFix: () => void;
  fixing: boolean;
}

const GRADE_STYLE: Record<CodeAnalysis['maintainabilityGrade'], string> = {
  A: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  B: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  C: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  D: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

export function AstInspector({ analysis, onAutoFix, fixing }: AstInspectorProps) {
  const [expanded, setExpanded] = useState(false);

  if (!analysis) return null;

  const fixableCount = analysis.issues.filter((i) => i.fixable).length;

  return (
    <div className="border-t border-zinc-800/80 bg-zinc-900/40 text-xs font-mono">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-2 text-zinc-300 hover:text-white transition"
        >
          <Activity className="w-3.5 h-3.5 text-emerald-400" />
          <span className="text-[11px]">AST INSPECTOR</span>
          <span
            className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${GRADE_STYLE[analysis.maintainabilityGrade]}`}
          >
            GRADE {analysis.maintainabilityGrade}
          </span>
          <span className="text-[11px] text-zinc-400">
            C={analysis.totalComplexity} · {analysis.symbols.length} symbols
          </span>
          {analysis.issues.length === 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
              <CheckCircle2 className="w-3 h-3" />
              0 issues
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
              <ShieldAlert className="w-3 h-3" />
              {analysis.issues.length} issue{analysis.issues.length > 1 ? 's' : ''}
            </span>
          )}
          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
        </button>

        {fixableCount > 0 && (
          <button
            type="button"
            onClick={onAutoFix}
            disabled={fixing}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[11px] transition"
          >
            <Wrench className="w-3 h-3" />
            Auto-Fix ({fixableCount})
          </button>
        )}
      </div>

      {expanded && (
        <div className="px-3 pb-2.5 pt-1 border-t border-zinc-800/60 space-y-2 max-h-40 overflow-y-auto">
          {analysis.symbols.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {analysis.symbols.map((sym, idx) => (
                <span
                  key={`${sym.name}-${idx}`}
                  className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] text-zinc-300"
                >
                  <span className="text-emerald-400">{sym.kind}</span> {sym.name} (L{sym.line}, C:{sym.complexity})
                </span>
              ))}
            </div>
          )}

          {analysis.issues.length > 0 && (
            <div className="space-y-1">
              {analysis.issues.map((issue) => (
                <div
                  key={issue.id}
                  className={`flex items-start gap-2 px-2.5 py-1.5 rounded border text-[11px] ${
                    issue.severity === 'error'
                      ? 'bg-rose-950/30 border-rose-500/30 text-rose-200'
                      : 'bg-amber-950/20 border-amber-500/30 text-amber-200'
                  }`}
                >
                  {issue.severity === 'error' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <span className="text-zinc-400 mr-1.5">L{issue.line}</span>
                    <span className="font-semibold mr-1.5">[{issue.rule}]</span>
                    <span>{issue.message}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
