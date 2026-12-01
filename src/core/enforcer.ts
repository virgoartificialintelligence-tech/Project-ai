import { getCommentPrefix } from './prompts.js';
import type { GeneratedFile, StrictnessMode } from './types.js';

const EXTENSION_BY_LANG: Record<string, string> = {
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  sql: 'sql',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  golang: 'go',
  html: 'html',
  css: 'css',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  json: 'json',
  yaml: 'yml',
  yml: 'yml',
  dockerfile: 'Dockerfile',
  java: 'java',
  cpp: 'cpp',
  c: 'c',
  diff: 'diff',
  markdown: 'md',
  md: 'md',
  text: 'txt',
};

const PROSE_LINE_PATTERNS: RegExp[] = [
  /^(sure|certainly|of\s+course|here\s+(is|are)|below\s+is|this\s+code|the\s+above|i\s+have|let\s+me\s+know|feel\s+free|hope\s+this|note\s+that|explanation:?|summary:?)/i,
  /^(you\s+can\s+run|to\s+use\s+this|in\s+this\s+implementation|key\s+changes:?)/i,
];

export function defaultFilename(language: string, index = 0): string {
  const norm = language.toLowerCase();
  if (norm === 'dockerfile') return index === 0 ? 'Dockerfile' : `Dockerfile.${index + 1}`;
  const ext = EXTENSION_BY_LANG[norm] ?? 'txt';
  const base =
    ext === 'html' ? 'index' : ext === 'sql' ? 'query' : ext === 'diff' ? 'changes' : 'main';
  return index === 0 ? `${base}.${ext}` : `${base}_${index + 1}.${ext}`;
}

export function normalizeLang(lang: string | undefined, fallback: string): string {
  if (!lang || !lang.trim()) return fallback;
  const l = lang.trim().toLowerCase();
  if (l === 'py') return 'python';
  if (l === 'ts') return 'typescript';
  if (l === 'js') return 'javascript';
  if (l === 'sh' || l === 'shell' || l === 'zsh') return 'bash';
  if (l === 'golang') return 'go';
  return l;
}

export function createUnifiedDiff(
  oldText: string,
  newText: string,
  filename = 'main.ts'
): string {
  const oldLines = oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText.replace(/\r\n/g, '\n').split('\n');

  // Simple LCS-based line diff
  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const hunks: string[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      hunks.push(` ${oldLines[i]}`);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      hunks.push(`-${oldLines[i]}`);
      i++;
    } else {
      hunks.push(`+${newLines[j]}`);
      j++;
    }
  }
  while (i < m) hunks.push(`-${oldLines[i++]}`);
  while (j < n) hunks.push(`+${newLines[j++]}`);

  return [
    `--- a/${filename}`,
    `+++ b/${filename}`,
    `@@ -1,${m} +1,${n} @@`,
    ...hunks,
  ].join('\n');
}

export function enforceCodeOnly(params: {
  rawOutput: string;
  fallbackLanguage: string;
  strictness: StrictnessMode;
  activeCode?: string;
  activeFilename?: string;
}): {
  files: GeneratedFile[];
  rawCode: string;
  proseStrippedLines: number;
} {
  const raw = params.rawOutput.replace(/\r\n/g, '\n').trim();
  const files: GeneratedFile[] = [];
  let proseStrippedLines = 0;

  // Match fenced code blocks ```lang\n...```
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  const matches = [...raw.matchAll(fenceRegex)];

  if (matches.length > 0) {
    // Count prose lines outside code blocks
    const outsideText = raw.replace(fenceRegex, '\n').trim();
    if (outsideText) {
      proseStrippedLines = outsideText
        .split('\n')
        .filter((line) => line.trim().length > 0).length;
    }

    matches.forEach((match, idx) => {
      const lang = normalizeLang(match[1], params.fallbackLanguage);
      let content = match[2].replace(/\n+$/, '');
      let filename = defaultFilename(lang, idx);

      // Check for file header comment on first line: // file: foo.ts or # file: foo.py
      const lines = content.split('\n');
      const firstLineMatch = lines[0]?.match(
        /^(?:\/\/|#|--|<!--)\s*file:\s*([^\s>]+)(?:\s*-->)?$/i
      );
      if (firstLineMatch) {
        filename = firstLineMatch[1].trim();
        content = lines.slice(1).join('\n').replace(/^\n+/, '');
      }

      if (params.strictness === 'pure') {
        content = stripConversationalComments(content);
      }

      files.push({ filename, language: lang, content });
    });
  } else {
    // Unfenced output: strip obvious prose lines at top/bottom
    const lines = raw.split('\n');
    const kept: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && PROSE_LINE_PATTERNS.some((p) => p.test(trimmed))) {
        proseStrippedLines++;
        continue;
      }
      kept.push(line);
    }
    let content = kept.join('\n').trim();
    if (params.strictness === 'pure') {
      content = stripConversationalComments(content);
    }
    files.push({
      filename: defaultFilename(params.fallbackLanguage, 0),
      language: params.fallbackLanguage,
      content,
    });
  }

  // Handle Diff mode enforcement
  if (params.strictness === 'diff') {
    const primary = files[0];
    if (primary && primary.language !== 'diff' && !primary.content.startsWith('--- ')) {
      const baseCode = params.activeCode ?? '';
      const diffFilename = params.activeFilename || primary.filename;
      const diffContent = createUnifiedDiff(baseCode, primary.content, diffFilename);
      const diffFile: GeneratedFile = {
        filename: `${diffFilename}.patch`,
        language: 'diff',
        content: diffContent,
      };
      return {
        files: [diffFile],
        rawCode: diffContent,
        proseStrippedLines,
      };
    }
  }

  // Combine rawCode
  const rawCode =
    files.length === 1
      ? files[0].content
      : files
          .map((f) => {
            const pfx = getCommentPrefix(f.language);
            const suffix = pfx === '<!--' ? ' -->' : '';
            return `${pfx} file: ${f.filename}${suffix}\n${f.content}`;
          })
          .join('\n\n');

  return { files, rawCode, proseStrippedLines };
}

function stripConversationalComments(code: string): string {
  const lines = code.split('\n');
  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    const commentMatch = trimmed.match(/^(?:\/\/|#|--)\s*(.+)$/);
    if (!commentMatch) return true;
    const body = commentMatch[1];
    return !/^(here is|sure|certainly|hope this|let me know|note:|note that)/i.test(body);
  });
  return filtered.join('\n').trim();
}
