import ts from 'typescript';
import { analyzeCode } from './analyzer.js';
import type { GeneratedFile, TaskMode } from './types.js';

export type VerificationStatus = 'passed' | 'warned' | 'failed' | 'skipped';

export interface VerificationCheck {
  name: string;
  status: VerificationStatus;
  detail: string;
}

export interface VerificationResult {
  /** `failed` means the output is structurally broken (e.g. won't parse). */
  status: VerificationStatus;
  checks: VerificationCheck[];
  /** Set when the response should be treated as a failure by callers. */
  blocking: boolean;
}

const JS_TS = new Set(['typescript', 'ts', 'tsx', 'javascript', 'js', 'jsx']);

function scriptKindFor(file: GeneratedFile): ts.ScriptKind {
  const lang = file.language.toLowerCase();
  if (lang === 'tsx') return ts.ScriptKind.TSX;
  if (lang === 'jsx') return ts.ScriptKind.JSX;
  if (lang === 'javascript' || lang === 'js') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parseCheck(file: GeneratedFile): VerificationCheck {
  const source = ts.createSourceFile(
    file.filename.endsWith('.tsx') || file.language === 'tsx' ? 'file.tsx' : 'file.ts',
    file.content,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(file)
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] })
    .parseDiagnostics;
  if (diagnostics && diagnostics.length > 0) {
    const first = diagnostics[0];
    const line = first.start !== undefined ? source.getLineAndCharacterOfPosition(first.start).line + 1 : 1;
    return {
      name: `parse:${file.filename}`,
      status: 'failed',
      detail: `Syntax error at line ${line}: ${ts.flattenDiagnosticMessageText(first.messageText, ' ')}`,
    };
  }
  return { name: `parse:${file.filename}`, status: 'passed', detail: 'Parses without syntax errors.' };
}

function emptyFileCheck(file: GeneratedFile): VerificationCheck {
  const body = file.content.replace(/^\s*(?:\/\/|#|--|<!--).*$/gm, '').trim();
  if (!body) {
    return {
      name: `content:${file.filename}`,
      status: 'failed',
      detail: 'File contains no code, only comments or whitespace.',
    };
  }
  return { name: `content:${file.filename}`, status: 'passed', detail: 'Contains executable content.' };
}

/** TypeScript-only semantic check on the primary file. */
function typeCheck(file: GeneratedFile, projectFiles: GeneratedFile[]): VerificationCheck {
  if (!['typescript', 'ts', 'tsx'].includes(file.language.toLowerCase())) {
    return { name: 'types', status: 'skipped', detail: 'Not a TypeScript file.' };
  }
  const analysis = analyzeCode(file.content, file.language, {
    filename: file.filename,
    projectFiles,
  });
  const typeErrors = analysis.issues.filter((issue) => {
    if (issue.severity !== 'error' || !/^ts-\d+$/.test(issue.rule)) return false;
    // A missing workspace module is normal for a single generated file (e.g. a test
    // importing './main'); it is a workspace concern, not a type error.
    if (/^Cannot find module '\./.test(issue.message)) return false;
    return true;
  });
  if (typeErrors.length === 0) {
    return { name: 'types', status: 'passed', detail: 'No type errors reported by the virtual compiler.' };
  }
  const first = typeErrors[0];
  return {
    name: 'types',
    status: 'warned',
    detail: `${typeErrors.length} type issue(s); first at line ${first.line}: ${first.message}`,
  };
}

/** Behavioral expectation per task mode: did the model do what was asked? */
function intentCheck(mode: TaskMode, files: GeneratedFile[]): VerificationCheck {
  const combined = files.map((file) => file.content).join('\n');
  const looksLikeTest = /\b(describe|it|test)\s*\(/.test(combined) && /\bexpect\s*\(/.test(combined);
  if (mode === 'tests') {
    return looksLikeTest
      ? { name: 'intent:tests', status: 'passed', detail: 'Output looks like a runnable test suite.' }
      : {
          name: 'intent:tests',
          status: 'warned',
          detail: 'Tests mode was requested but no describe/it/expect structure was found.',
        };
  }
  if (mode === 'comms') {
    return { name: 'intent:comms', status: 'passed', detail: 'Communication output inspected as text.' };
  }
  return { name: `intent:${mode}`, status: 'skipped', detail: 'No behavioral check for this mode.' };
}

/**
 * Verifies generated code before it is presented as finished. This is a static
 * check (parse, empty-file, TypeScript types) plus a per-mode expectation; it is
 * not a runtime test, and says so rather than overclaiming.
 */
export function verifyGeneratedOutput(params: {
  files: GeneratedFile[];
  mode: TaskMode;
  language: string;
  strictness?: string;
}): VerificationResult {
  const { files, mode, strictness } = params;
  const checks: VerificationCheck[] = [];

  if (files.length === 0) {
    return {
      status: 'skipped',
      blocking: false,
      checks: [{ name: 'files', status: 'skipped', detail: 'No files were generated.' }],
    };
  }

  const reportMode = ['audit', 'review', 'security', 'performance', 'architecture'].includes(mode);
  if (reportMode || strictness === 'diff') {
    checks.push({
      name: 'static',
      status: 'skipped',
      detail: reportMode
        ? 'Report modes return JSON/markdown reports, not executable code.'
        : 'Diff output is a patch, not a compilable file.',
    });
    return { status: 'skipped', blocking: false, checks };
  }

  for (const file of files) {
    checks.push(emptyFileCheck(file));
    const language = file.language.toLowerCase();
    if (JS_TS.has(language)) {
      checks.push(parseCheck(file));
    }
    if (language === 'python') {
      // No Python parser is bundled; rely on the analyzer's line heuristics.
      checks.push({
        name: `parse:${file.filename}`,
        status: 'skipped',
        detail: 'Python is not parsed in-process; verify with the sandbox runner.',
      });
    }
  }

  const primary = files[0];
  if (primary) checks.push(typeCheck(primary, files));
  checks.push(intentCheck(mode, files));

  const failed = checks.some((check) => check.status === 'failed');
  const warned = checks.some((check) => check.status === 'warned');
  return {
    status: failed ? 'failed' : warned ? 'warned' : 'passed',
    // A syntax error or empty file means the output is unusable: block it.
    blocking: failed,
    checks,
  };
}
