import hljs from 'highlight.js';
import { useMemo } from 'react';

interface CodeViewerProps {
  code: string;
  language: string;
  editable: boolean;
  onChange: (nextCode: string) => void;
}

export function CodeViewer({ code, language, editable, onChange }: CodeViewerProps) {
  const highlightedLines = useMemo(() => {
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
  }, [code, language]);

  if (editable) {
    return (
      <textarea
        value={code}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        className="code-editor w-full h-full resize-none bg-zinc-950 text-zinc-100 p-4 text-[13px] leading-6 focus:outline-none"
        placeholder="// Paste or write code here, then use Fix / Refactor / Tests / Comment-Explain..."
      />
    );
  }

  return (
    <div className="w-full h-full overflow-auto bg-zinc-950 text-[13px] leading-6 font-mono">
      <table className="w-full border-collapse">
        <tbody>
          {highlightedLines.map((lineHtml, idx) => (
            <tr key={idx} className="hover:bg-zinc-900/60">
              <td className="select-none text-right pr-4 pl-4 text-zinc-600 w-12 align-top border-r border-zinc-900">
                {idx + 1}
              </td>
              <td className="pl-4 pr-4 whitespace-pre align-top text-zinc-100">
                <span
                  className="hljs"
                  dangerouslySetInnerHTML={{ __html: lineHtml || '&nbsp;' }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
