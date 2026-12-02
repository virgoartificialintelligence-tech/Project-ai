import type { ReactNode } from 'react';

interface MessageBlock {
  type: 'text' | 'code';
  content: string;
  language?: string;
}

function splitMessage(content: string): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  const fence = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = fence.exec(content))) {
    if (match.index > cursor) {
      blocks.push({ type: 'text', content: content.slice(cursor, match.index) });
    }
    blocks.push({ type: 'code', language: match[1].trim(), content: match[2].replace(/\n$/, '') });
    cursor = fence.lastIndex;
  }

  if (cursor < content.length) blocks.push({ type: 'text', content: content.slice(cursor) });
  return blocks;
}

function renderInline(text: string): ReactNode[] {
  const token = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  return text.split(token).filter(Boolean).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={index} className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[0.9em] text-emerald-200">{part.slice(1, -1)}</code>;
    }
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return <strong key={index} className="font-semibold text-zinc-100">{part.slice(2, -2)}</strong>;
    }
    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }
    const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(part);
    if (link) {
      return <a key={index} href={link[2]} target="_blank" rel="noreferrer noopener" className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200">{link[1]}</a>;
    }
    return part;
  });
}

function renderTextBlock(content: string, blockIndex: number): ReactNode[] {
  const output: ReactNode[] = [];
  const lines = content.split(/\r?\n/);
  let paragraph: string[] = [];
  let listItems: string[] = [];
  let listType: 'ul' | 'ol' | null = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      output.push(<p key={`${blockIndex}-p-${output.length}`} className="whitespace-pre-wrap leading-7 text-zinc-300">{renderInline(paragraph.join('\n'))}</p>);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    const items = listItems.map((item, index) => <li key={index} className="pl-0.5">{renderInline(item)}</li>);
    output.push(listType === 'ul'
      ? <ul key={`${blockIndex}-ul-${output.length}`} className="list-disc space-y-1 pl-5 text-zinc-300">{items}</ul>
      : <ol key={`${blockIndex}-ol-${output.length}`} className="list-decimal space-y-1 pl-5 text-zinc-300">{items}</ol>);
    listItems = [];
    listType = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    const unordered = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    if (heading) {
      flushParagraph();
      flushList();
      output.push(<h3 key={`${blockIndex}-h-${output.length}`} className="pt-1 font-semibold text-zinc-100">{renderInline(heading[2])}</h3>);
      continue;
    }

    if (unordered || ordered) {
      flushParagraph();
      const nextType = unordered ? 'ul' : 'ol';
      if (listType && listType !== nextType) flushList();
      listType = nextType;
      listItems.push((unordered ?? ordered)![1]);
      continue;
    }

    flushList();
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      output.push(<blockquote key={`${blockIndex}-q-${output.length}`} className="border-l-2 border-emerald-500/40 pl-3 text-zinc-400">{renderInline(quote[1])}</blockquote>);
      continue;
    }
    paragraph.push(line);
  }

  flushParagraph();
  flushList();
  return output;
}

export function AssistantMessage({ content }: { content: string }) {
  return (
    <div className="space-y-3 break-words text-sm">
      {splitMessage(content).map((block, index) => block.type === 'code'
        ? (
          <div key={`code-${index}`} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
            {block.language && <div className="border-b border-zinc-800 px-3 py-1.5 text-[10px] text-zinc-500">{block.language}</div>}
            <pre className="max-h-[420px] overflow-auto p-3 text-xs leading-6 text-zinc-200"><code>{block.content}</code></pre>
          </div>
        )
        : <div key={`text-${index}`} className="space-y-3">{renderTextBlock(block.content, index)}</div>)}
    </div>
  );
}
