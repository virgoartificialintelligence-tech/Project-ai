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

  // Parse fenced blocks ```lang\n...``` by pairing fence markers in order. This
  // also recovers a final block that was cut off mid-stream (an unpaired opening
  // fence) instead of dumping raw markdown into the workspace file.
  const fencePositions: number[] = [];
  for (let at = raw.indexOf('```'); at !== -1; at = raw.indexOf('```', at + 3)) {
    fencePositions.push(at);
  }

  const blocks: Array<{ lang: string; content: string; outsideBefore: string }> = [];
  let cursor = 0;
  for (let f = 0; f + 1 < fencePositions.length; f += 2) {
    const openAt = fencePositions[f];
    const closeAt = fencePositions[f + 1];
    const afterOpen = raw.slice(openAt + 3, closeAt);
    const newlineIdx = afterOpen.indexOf('\n');
    const maybeLang = (newlineIdx >= 0 ? afterOpen.slice(0, newlineIdx) : afterOpen).trim();
    const lang = /^[a-zA-Z0-9_+-]*$/.test(maybeLang) ? normalizeLang(maybeLang, params.fallbackLanguage) : '';
    const body = newlineIdx >= 0 ? afterOpen.slice(newlineIdx + 1) : '';
    blocks.push({
      lang: lang || params.fallbackLanguage,
      content: body.replace(/\n+$/, ''),
      outsideBefore: raw.slice(cursor, openAt),
    });
    cursor = closeAt + 3;
  }
  if (fencePositions.length % 2 === 1) {
    // Unclosed final fence: keep whatever completed lines were streamed.
    const openAt = fencePositions[fencePositions.length - 1];
    const afterOpen = raw.slice(openAt + 3);
    const newlineIdx = afterOpen.indexOf('\n');
    if (newlineIdx >= 0) {
      const maybeLang = afterOpen.slice(0, newlineIdx).trim();
      const lang = /^[a-zA-Z0-9_+-]*$/.test(maybeLang) ? normalizeLang(maybeLang, params.fallbackLanguage) : '';
      const body = afterOpen.slice(newlineIdx + 1).replace(/\n+$/, '');
      if (body.trim()) {
        blocks.push({
          lang: lang || params.fallbackLanguage,
          content: body,
          outsideBefore: raw.slice(cursor, openAt),
        });
        cursor = raw.length;
      }
    }
  }

  // Count prose lines that live outside any code block.
  const outerText = blocks.length > 0
    ? `${blocks.map((block) => block.outsideBefore).join('\n')}\n${raw.slice(cursor)}`
    : raw;
  proseStrippedLines = outerText
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith('```');
    }).length;

  if (blocks.length > 0) {
    blocks.forEach((block, idx) => {
      const lang = block.lang;
      let content = block.content;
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

const CONVERSATIONAL_COMMENT =
  /^(here is|here are|sure[,!]|certainly[,!]|of course[,!]|hope this|let me know|feel free|happy to help|i hope|this code|the above|below is|explanation|summary\b)/i;

/**
 * Drops comments that are clearly chat filler ("// Here is the code"). Technical
 * comments such as "# Note that this caches results" are preserved: only
 * conversational openers are removed, and only the specific prefix, so the
 * remaining technical note survives on its own line.
 */
function stripConversationalComments(code: string): string {
  const lines = code.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const commentMatch = trimmed.match(/^(?:\/\/|#|--)\s*(.+)$/);
    if (!commentMatch) {
      kept.push(line);
      continue;
    }
    if (!CONVERSATIONAL_COMMENT.test(commentMatch[1])) {
      kept.push(line);
      continue;
    }
    // "// Here is the code" is removed; "// Note that X" keeps the technical body.
    const noteBody = commentMatch[1].replace(/^(?:note\s*:?\s*|note\s+that\s+)/i, '').trim();
    const prefix = trimmed.startsWith('--') ? '--' : trimmed.startsWith('//') ? '//' : '#';
    if (noteBody && noteBody !== commentMatch[1]) {
      const indent = line.match(/^\s*/)?.[0] ?? '';
      kept.push(`${indent}${prefix} ${noteBody}`);
    }
  }
  return kept.join('\n').trim();
}
