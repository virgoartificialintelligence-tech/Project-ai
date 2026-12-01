import hljs from 'highlight.js';
import { useMemo } from 'react';
import type { DiagnosticIssue } from '../../../src/core/analyzer';

interface CodeViewerProps {
  code: string;
  language: string;
  editable: boolean;
  issues?: DiagnosticIssue[];
  onChange: (nextCode: string) => void;
}

export function CodeViewer({ code, language, editable, issues = [], onChange }: CodeViewerProps) {
  const isDiff = language === 'diff';

  const issueByLine = useMemo(() => {
    const map = new Map<number, DiagnosticIssue>();
    for (const issue of issues) {
      if (!map.has(issue.line) || issue.severity === 'error') {
        map.set(issue.line, issue);
      }
    }
    return map;
  }, [issues]);

  const highlightedLines = useMemo(() => {
    if (isDiff) {
      return code.split('\n');
    }
    const lang = language === 'tsx' ? 'typescript' : language === 'jsx' ? 'javascript' : language;
    let html = '';
    try {
      if (lang && hljs.getLanguage(lang)) {
        html = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
      } else {
        html = hljs.highlightAuto(code).value;
      }
    } catch {
      html = code
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    return html.split('\n');
  }, [code, language, isDiff]);

  if (editable) {
    return (
      <textarea
        value={code}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        className="code-editor w-full h-full resize-none bg-zinc-950 text-zinc-100 p-4 text-[13px] leading-6 focus:outline-none"
        placeholder="// Paste or write code here, then use Fix / Refactor / Tests / Audit / Comment-Explain..."
      />
    );
  }

  return (
    <div className="w-full h-full overflow-auto bg-zinc-950 text-[13px] leading-6 font-mono">
      <table className="w-full border-collapse">
        <tbody>
          {highlightedLines.map((lineContent, idx) => {
            const lineNum = idx + 1;
            const diag = issueByLine.get(lineNum);

            if (isDiff) {
              const rowClass = lineContent.startsWith('+') && !lineContent.startsWith('+++')
                ? 'bg-emerald-500/10 text-emerald-300'
                : lineContent.startsWith('-') && !lineContent.startsWith('---')
                  ? 'bg-rose-500/10 text-rose-300'
                  : lineContent.startsWith('@@')
                    ? 'bg-cyan-500/10 text-cyan-300'
                    : 'text-zinc-400';
              return (
                <tr key={idx} className={rowClass}>
                  <td className="select-none text-right pr-3 pl-3 text-zinc-600 w-10 align-top border-r border-zinc-900">
                    {lineNum}
                  </td>
                  <td className="pl-4 pr-4 whitespace-pre align-top">
                    {lineContent || '\u00a0'}
                  </td>
                </tr>
              );
            }

            return (
              <tr
                key={idx}
                className={`hover:bg-zinc-900/60 ${
                  diag?.severity === 'error'
                    ? 'bg-rose-500/5'
                    : diag?.severity === 'warning'
                      ? 'bg-amber-500/5'
                      : ''
                }`}
                title={diag ? `[${diag.rule}] ${diag.message}` : undefined}
              >
                <td className="select-none text-right pr-3 pl-3 text-zinc-600 w-12 align-top border-r border-zinc-900">
                  <span className="inline-flex items-center gap-1.5 justify-end">
                    {diag && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          diag.severity === 'error' ? 'bg-rose-400' : 'bg-amber-400'
                        }`}
                      />
                    )}
                    {lineNum}
                  </span>
                </td>
                <td className="pl-4 pr-4 whitespace-pre align-top text-zinc-100">
                  <span
                    className="hljs"
                    dangerouslySetInnerHTML={{ __html: lineContent || '&nbsp;' }}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
