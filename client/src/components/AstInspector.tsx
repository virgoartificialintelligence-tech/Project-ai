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

  const fixableCount = analysis.issues.filter((issue) => issue.fixable).length;

  return (
    <div className="border-t border-zinc-800/80 bg-zinc-950 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-2 text-zinc-300 transition hover:text-white"
        >
          <Activity className="h-3.5 w-3.5 text-emerald-400" />
          <span className="font-medium text-zinc-200">Code health</span>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${GRADE_STYLE[analysis.maintainabilityGrade]}`}>
            Grade {analysis.maintainabilityGrade}
          </span>
          {analysis.issues.length === 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
              <CheckCircle2 className="h-3 w-3" />
              No issues
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
              <ShieldAlert className="h-3 w-3" />
              {analysis.issues.length} issue{analysis.issues.length > 1 ? 's' : ''}
            </span>
          )}
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {fixableCount > 0 && (
          <button
            type="button"
            onClick={onAutoFix}
            disabled={fixing}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
          >
            <Wrench className="h-3 w-3" />
            Fix issues
          </button>
        )}
      </div>

      {expanded && (
        <div className="max-h-40 space-y-2 overflow-y-auto border-t border-zinc-800/60 px-4 pb-3 pt-2">
          {analysis.symbols.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {analysis.symbols.map((symbol, index) => (
                <span
                  key={`${symbol.name}-${index}`}
                  className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300"
                >
                  <span className="text-emerald-400">{symbol.kind}</span> {symbol.name} (line {symbol.line})
                </span>
              ))}
            </div>
          )}

          {analysis.issues.length > 0 && (
            <div className="space-y-1">
              {analysis.issues.map((issue) => (
                <div
                  key={issue.id}
                  className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                    issue.severity === 'error'
                      ? 'border-rose-500/30 bg-rose-950/30 text-rose-200'
                      : 'border-amber-500/30 bg-amber-950/20 text-amber-200'
                  }`}
                >
                  {issue.severity === 'error' ? (
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  )}
                  <div>
                    <span className="mr-1.5 text-zinc-400">Line {issue.line}</span>
                    <span className="mr-1.5 font-semibold">[{issue.rule}]</span>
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
