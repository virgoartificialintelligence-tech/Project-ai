import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

/**
 * Only the languages this app can actually produce are registered. Importing the
 * full `highlight.js` bundle (as before) pulled in ~190 grammars for 979 kB; this
 * registers 18 and stays within the supported-language allow-list.
 */
const LANGUAGES: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  bash,
  c,
  cpp,
  css,
  diff,
  dockerfile,
  go,
  java,
  javascript,
  json,
  markdown,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};
for (const [name, definition] of Object.entries(LANGUAGES)) {
  hljs.registerLanguage(name, definition);
}
// Common aliases used by the file workspace.
for (const [alias, target] of [
  ['js', 'javascript'],
  ['jsx', 'javascript'],
  ['ts', 'typescript'],
  ['tsx', 'typescript'],
  ['py', 'python'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['yml', 'yaml'],
  ['html', 'xml'],
  ['md', 'markdown'],
] as const) {
  hljs.registerAliases(alias, { languageName: target });
}
import { useMemo } from 'react';
import type { DiagnosticIssue } from '../../../src/core/analyzer';

interface CodeViewerProps {
  code: string;
  language: string;
  editable: boolean;
  issues?: DiagnosticIssue[];
  onChange: (nextCode: string) => void;
}

/**
 * Splits highlighted HTML into per-line fragments. Highlight.js can emit a span
 * that opens on one line and closes several lines later (block comments,
 * template strings). Naively splitting on "\n" leaves those later rows with
 * unbalanced markup, which breaks the table layout. Close every open span at a
 * line break and reopen it on the next line.
 */
export function splitHighlightedLines(html: string): string[] {
  const lines = html.split('\n');
  const openStack: string[] = [];
  return lines.map((line) => {
    const prefix = openStack.map((tag) => tag).join('');
    const tagRegex = /<(\/?)span\b[^>]*>/g;
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(line)) !== null) {
      if (match[1] === '/') openStack.pop();
      else openStack.push(match[0]);
    }
    const suffix = '</span>'.repeat(openStack.length);
    return `${prefix}${line}${suffix}`;
  });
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

  const normalizedCode = useMemo(() => code.replace(/\r\n/g, '\n'), [code]);

  const highlightedLines = useMemo(() => {
    if (isDiff) {
      return normalizedCode.split('\n');
    }
    const lang = language === 'tsx' ? 'typescript' : language === 'jsx' ? 'javascript' : language;
    let html = '';
    try {
      if (lang && hljs.getLanguage(lang)) {
        html = hljs.highlight(normalizedCode, { language: lang, ignoreIllegals: true }).value;
      } else {
        html = hljs.highlightAuto(normalizedCode).value;
      }
    } catch {
      html = normalizedCode
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    return splitHighlightedLines(html);
  }, [normalizedCode, language, isDiff]);

  if (editable) {
    return (
      <textarea
        value={code}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        className="code-editor w-full h-full resize-none bg-zinc-950 text-zinc-100 p-4 text-[13px] leading-6 focus:outline-none"
        placeholder="Write or paste your code here…"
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
