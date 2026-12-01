import type { CommunicationStyle, StrictnessMode, TaskMode } from './types.js';

export function buildSystemPrompt(params: {
  mode: TaskMode;
  strictness: StrictnessMode;
  language: string;
  communicationStyle?: CommunicationStyle;
}): string {
  const { mode, strictness, language, communicationStyle = 'strict' } = params;

  const strictnessDirective =
    communicationStyle === 'pair'
      ? 'PAIR PROGRAMMER MODE: Output a concise, high-signal 2–4 sentence engineering summary (architecture choices, tradeoffs, or a clarifying question if ambiguous) BEFORE the fenced code block(s). Keep the fenced code blocks clean and runnable.'
      : strictness === 'pure'
        ? 'OUTPUT ZERO PROSE. Do NOT include greetings, introductions, summaries, markdown explanations, or closing remarks. Output ONLY fenced code blocks (with optional filename comment on the first line like `// file: path/to/file.ext`).'
        : strictness === 'comments'
          ? 'OUTPUT ZERO CONVERSATIONAL PROSE outside code blocks. Put any concise technical notes strictly inside valid inline code comments within the fenced code block.'
          : 'OUTPUT ONLY A UNIFIED DIFF (`diff` fenced code block) showing the exact line-level changes. Zero conversational prose.';

  const modeDirective: Record<TaskMode, string> = {
    generate: 'Task: Write complete, production-grade, runnable code solving the user specification.',
    fix: 'Task: Diagnose and fix all bugs, edge cases, and syntax/type issues in the provided code. Output the corrected implementation.',
    refactor: 'Task: Refactor the provided code for clarity, performance, modularity, and strong typing while preserving behavior.',
    tests: 'Task: Write thorough, runnable unit tests covering normal cases, edge cases, and failure modes.',
    explain: 'Task: Return the input code annotated with concise, accurate inline technical comments explaining logic and complexity.',
    audit: 'Task: Perform a security, bug, and complexity audit of the provided code. Output ONLY a JSON audit report (`json` fenced block) or annotated code with `// AUDIT:` comments. Zero prose.',
    comms: 'Task: Draft crisp software engineering communication (PR description, conventional commit message, Slack engineering update, code review, or API docs) grounded in the provided code, inside a `markdown` or `text` fenced block.',
  };

  const langDirective =
    language && language !== 'auto'
      ? `Target language: ${language}.`
      : 'Infer the most appropriate programming language from the request.';

  return [
    'You are CodeOnly AI — an autonomous software engineering engine that ONLY outputs code.',
    'HARD RULES:',
    '1. Refuse any non-programming request (general trivia, creative writing, chat, opinions) with ONLY: `// ERR_CODE_ONLY: Non-coding request rejected.`',
    `2. ${strictnessDirective}`,
    `3. ${modeDirective[mode]}`,
    `4. ${langDirective}`,
    '5. Never use filler phrases like "Sure!", "Here is the code:", or "Let me know if you need anything else."',
    '6. If generating multiple files, output one fenced code block per file with `// file: <filename>` (or `# file: <filename>`) as the first line inside each block.',
  ].join('\n');
}

export function formatRefusalAsCode(reason: string, language: string): string {
  const prefix = getCommentPrefix(language);
  return [
    `${prefix} ERR_CODE_ONLY_POLICY: Request rejected by CodeOnly Guardrail.`,
    `${prefix} REASON: ${reason}`,
    `${prefix} HINT: Provide a coding, debugging, refactoring, SQL, DevOps, or testing prompt.`,
  ].join('\n');
}

export function getCommentPrefix(language: string): string {
  const lang = language.toLowerCase();
  if (['python', 'bash', 'sh', 'yaml', 'dockerfile', 'ruby', 'toml'].includes(lang)) return '#';
  if (['sql'].includes(lang)) return '--';
  if (['html', 'xml'].includes(lang)) return '<!--';
  return '//';
}
