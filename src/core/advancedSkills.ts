import ts from 'typescript';
import { analyzeCode, type CodeAnalysis, type DiagnosticIssue } from './analyzer.js';
import type { GeneratedFile, TaskMode } from './types.js';

function posixNormalize(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function posixDirname(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx === -1 ? '.' : normalized.slice(0, idx) || '/';
}

function posixExtname(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

function posixJoin(a: string, b: string): string {
  if (!a || a === '.') return posixNormalize(b);
  return posixNormalize(`${a}/${b}`);
}

export type AdvancedAnalysisMode = Extract<TaskMode, 'review' | 'security' | 'performance' | 'architecture'>;

export interface AdvancedSkillResult {
  rawOutput: string;
  intent: string;
  steps: string[];
}

const SECURITY_RULES = new Set([
  'no-eval',
  'no-eval-exec',
  'no-inner-html',
  'no-hardcoded-secrets',
  'sql-injection',
  'command-injection',
  'unsafe-yaml-load',
  'unsafe-pickle-load',
  'prototype-pollution',
  'weak-crypto',
  'insecure-random',
  'path-traversal',
]);

const PERFORMANCE_RULES = new Set([
  'nested-loop',
  'await-in-loop',
  'sort-in-loop',
  'regex-in-loop',
  'json-clone-in-loop',
  'select-star',
]);

const ANALYZABLE_LANGUAGES = new Set(['javascript', 'js', 'jsx', 'typescript', 'ts', 'tsx', 'python', 'py', 'sql']);

const RECOMMENDATIONS: Record<string, string> = {
  'no-var': 'Use const by default and let only for values that are reassigned.',
  eqeqeq: 'Use strict equality and explicitly handle type coercion.',
  'off-by-one-bounds': 'Review the loop boundary and ensure the last valid index is length - 1.',
  'no-inner-html': 'Use textContent for plain text or sanitize and validate trusted markup.',
  'no-eval': 'Replace dynamic code execution with an explicit parser or a closed dispatch table.',
  'no-eval-exec': 'Avoid eval/exec; parse input as data and call explicit functions.',
  'no-hardcoded-secrets': 'Rotate the exposed credential, then load secrets from a managed environment variable or secret store.',
  'require-await-fetch': 'Await the Promise or return/handle it explicitly so failures are observable.',
  'no-empty-catch': 'Handle the expected error, add useful context, or rethrow it.',
  'no-mutable-default': 'Use None as the default and create a fresh collection inside the function.',
  'is-none': 'Use identity checks: `is None` or `is not None`.',
  'no-bare-except': 'Catch the narrowest expected exception instead of intercepting process control errors.',
  'sql-injection': 'Use parameterized queries and pass user values separately from the SQL string.',
  'command-injection': 'Pass arguments as an array to a safe process API; avoid shell interpolation.',
  'unsafe-yaml-load': 'Use yaml.safe_load for untrusted YAML input.',
  'unsafe-pickle-load': 'Do not unpickle untrusted data; use a data-only serialization format.',
  'prototype-pollution': 'Never write untrusted keys to `__proto__` or `constructor.prototype`; use `Map` or `Object.create(null)` and reject prototype keys.',
  'weak-crypto': 'Replace broken digests (`md5`, `sha1`) with `sha256`, `sha512`, or `scrypt`/`argon2` for password hashing.',
  'insecure-random': 'Use `crypto.randomBytes()` or `crypto.randomUUID()` instead of `Math.random()` for security-sensitive values.',
  'path-traversal': 'Resolve paths against an allowlisted base directory with `path.resolve` and verify the resolved path starts with the base prefix.',
  'nested-loop': 'Check whether an index, map, set, or precomputed lookup can reduce repeated comparisons.',
  'await-in-loop': 'If iterations are independent, run bounded concurrent work with Promise.all; otherwise keep the ordering explicit.',
  'sort-in-loop': 'Move sorting outside the loop or sort once and reuse the result.',
  'regex-in-loop': 'Compile the regular expression once outside the loop and reuse the compiled RegExp instance.',
  'json-clone-in-loop': 'Move deep cloning out of hot loops or use shallow copies of only the fields that change.',
  'select-star': 'Select only the columns the caller needs and verify the query plan uses appropriate indexes.',
};

function makeReportFile(filename: string, report: unknown): string {
  return [
    '```json',
    `// file: ${filename}`,
    JSON.stringify(report, null, 2),
    '```',
  ].join('\n');
}

function codeFiles(params: {
  activeCode?: string;
  activeFilename?: string;
  language: string;
  projectFiles?: GeneratedFile[];
}): GeneratedFile[] {
  const files = (params.projectFiles ?? []).filter((file) => file.content.trim());
  if (params.activeCode?.trim()) {
    const filename = params.activeFilename || 'active-file';
    const existingIndex = files.findIndex((file) => file.filename === filename);
    const activeFile: GeneratedFile = {
      filename,
      language: params.language,
      content: params.activeCode,
    };
    if (existingIndex >= 0) files[existingIndex] = activeFile;
    else files.unshift(activeFile);
  }
  return files;
}

function findingForIssue(issue: DiagnosticIssue, filename: string) {
  return {
    severity: issue.severity,
    file: filename,
    line: issue.line,
    rule: issue.rule,
    evidence: issue.message,
    recommendation: RECOMMENDATIONS[issue.rule] ?? 'Review the surrounding code and add a focused regression test before changing behavior.',
  };
}

function analyzeFile(file: GeneratedFile, projectFiles: GeneratedFile[]): CodeAnalysis {
  return analyzeCode(file.content, file.language, {
    filename: file.filename,
    projectFiles,
  });
}

function createCodeReport(
  mode: Exclude<AdvancedAnalysisMode, 'architecture'>,
  params: { activeCode?: string; activeFilename?: string; language: string; projectFiles?: GeneratedFile[] }
): AdvancedSkillResult {
  const allFiles = codeFiles(params);
  const target = allFiles.find((file) => file.filename === params.activeFilename) ?? allFiles[0];
  const files = allFiles.slice(0, 250);
  const analysisFiles = target && !files.some((file) => file.filename === target.filename)
    ? [...files.slice(0, 249), target]
    : files;
  const targetLanguage = target?.language.toLowerCase();
  const modeHasAnalyzer = Boolean(
    targetLanguage &&
    ANALYZABLE_LANGUAGES.has(targetLanguage) &&
    !(mode === 'security' && targetLanguage === 'sql')
  );
  const analysis = target && modeHasAnalyzer ? analyzeFile(target, analysisFiles) : null;
  const issues = analysis?.issues ?? [];
  const findings =
    mode === 'security'
      ? issues.filter((issue) => SECURITY_RULES.has(issue.rule))
      : mode === 'performance'
        ? issues.filter((issue) => PERFORMANCE_RULES.has(issue.rule))
        : issues;

  const filename = mode === 'security'
    ? 'security-review.json'
    : mode === 'performance'
      ? 'performance-review.json'
      : 'code-review.json';
  const label = mode === 'security' ? 'security review' : mode === 'performance' ? 'performance review' : 'code review';
  const summary = analysis
    ? {
        findingCount: findings.length,
        maintainabilityGrade: analysis.maintainabilityGrade,
        lines: analysis.lines,
        cyclomaticComplexity: analysis.totalComplexity,
        status: findings.length === 0 ? 'No findings from the available static checks.' : `${findings.length} actionable finding(s) require review.`,
      }
    : target
      ? {
          findingCount: 0,
          status: `No ${mode} static checks are implemented for ${target.language}; an empty findings list is not evidence that the source is safe.`,
        }
      : { findingCount: 0, status: 'No source file was provided. Open a file or import a project, then run the review again.' };
  const report = {
    schema: `codeonly-${mode}-report/v1`,
    mode,
    target: target ? { file: target.filename, language: target.language } : null,
    summary,
    coverage: {
      status: analysis ? 'analyzed' : target ? 'unsupported' : 'no_source',
      analyzedFileCount: analysis ? 1 : 0,
      availableSourceFileCount: allFiles.length,
      projectContextTruncated: allFiles.length > analysisFiles.length,
    },
    findings: findings.map((issue) => findingForIssue(issue, target?.filename ?? 'unknown')),
    strengths: analysis
      ? [
          `${analysis.symbols.length} code symbol(s) inspected.`,
          ...(analysis.maintainabilityGrade === 'A' ? ['The static maintainability checks found no major structural warning.'] : []),
        ]
      : [],
    limitations: 'Static analysis is heuristic and checks only the selected file for supported rules. Coverage is implemented for JavaScript/TypeScript, Python, and selected SQL patterns; TypeScript project context is capped at 250 supplied files. A clean report does not prove code is secure, correct, or fast. Run tests and validate behavior in the target environment.',
  };

  return {
    rawOutput: makeReportFile(filename, report),
    intent: `advanced_${mode}_review`,
    steps: [
      `Advanced skill: ${label}`,
      `${allFiles.length} source file(s) supplied; ${analysisFiles.length} included for context`,
      target ? `${analysis ? 'Analyzed' : 'No analyzer available for'} ${target.filename}` : 'No source file available for analysis',
      `${findings.length} finding(s) returned`,
    ],
  };
}

function normalizeModulePath(filename: string): string {
  return posixNormalize(filename.replace(/\\/g, '/').replace(/^\.\//, '')).replace(/^\//, '');
}

function collectModuleSpecifiers(file: GeneratedFile): string[] {
  const language = file.language.toLowerCase();
  const filename = file.filename.toLowerCase();
  if (['typescript', 'ts', 'tsx', 'javascript', 'js', 'jsx'].includes(language) || /\.(?:[cm]?[jt]sx?)$/.test(filename)) {
    const scriptKind = /\.tsx$|\.jsx$/.test(filename) || ['tsx', 'jsx'].includes(language)
      ? ts.ScriptKind.TSX
      : language === 'javascript' || language === 'js' || /\.jsx?$/.test(filename)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file.filename, file.content, ts.ScriptTarget.Latest, true, scriptKind);
    const imports: string[] = [];
    const visit = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push(node.moduleSpecifier.text);
      } else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require') &&
        node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      ) {
        imports.push(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return imports;
  }

  if (language === 'python' || filename.endsWith('.py')) {
    return file.content.split(/\r?\n/).flatMap((line) => {
      const fromImport = line.match(/^\s*from\s+(\.+[\w.]*)\s+import\b/);
      const relativeImport = line.match(/^\s*import\s+(\.[\w.]*)/);
      return fromImport?.[1] ?? relativeImport?.[1] ?? [];
    });
  }

  return [];
}

function resolveRelativeModule(from: string, specifier: string, available: Set<string>): string | null {
  const base = normalizeModulePath(posixJoin(posixDirname(from), specifier));
  const extension = posixExtname(base);
  const candidates = new Set<string>([base]);
  if (extension) {
    const stem = base.slice(0, -extension.length);
    candidates.add(stem);
    if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) {
      candidates.add(`${stem}.ts`);
      candidates.add(`${stem}.tsx`);
      candidates.add(`${stem}.js`);
      candidates.add(`${stem}.jsx`);
    }
  } else {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.json']) {
      candidates.add(`${base}${ext}`);
    }
  }
  for (const candidate of [...candidates]) {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.py', '.json']) {
      candidates.add(`${candidate.replace(/\/$/, '')}/index${ext}`);
    }
  }
  return [...candidates].find((candidate) => available.has(candidate)) ?? null;
}

function findDependencyCycles(files: string[], edges: Array<{ from: string; to: string }>): string[][] {
  const adjacency = new Map(files.map((file) => [file, [] as string[]]));
  for (const edge of edges) adjacency.get(edge.from)?.push(edge.to);

  let nextIndex = 0;
  const indexByNode = new Map<string, number>();
  const lowLinkByNode = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];

  const connect = (node: string) => {
    indexByNode.set(node, nextIndex);
    lowLinkByNode.set(node, nextIndex);
    nextIndex++;
    stack.push(node);
    onStack.add(node);

    for (const neighbor of adjacency.get(node) ?? []) {
      if (!indexByNode.has(neighbor)) {
        connect(neighbor);
        lowLinkByNode.set(node, Math.min(lowLinkByNode.get(node)!, lowLinkByNode.get(neighbor)!));
      } else if (onStack.has(neighbor)) {
        lowLinkByNode.set(node, Math.min(lowLinkByNode.get(node)!, indexByNode.get(neighbor)!));
      }
    }

    if (lowLinkByNode.get(node) === indexByNode.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      const selfLoop = component.length === 1 && (adjacency.get(component[0]) ?? []).includes(component[0]);
      if (component.length > 1 || selfLoop) cycles.push(component.sort());
    }
  };

  for (const file of files) {
    if (!indexByNode.has(file)) connect(file);
  }
  return cycles;
}

function createArchitectureReport(params: {
  activeCode?: string;
  activeFilename?: string;
  language: string;
  projectFiles?: GeneratedFile[];
}): AdvancedSkillResult {
  const allFiles = codeFiles(params);
  const files = allFiles.slice(0, 250);
  const modules = files.map((file) => ({ file, path: normalizeModulePath(file.filename) }));
  const available = new Set(modules.map((module) => module.path));
  const edges: Array<{ from: string; to: string }> = [];
  const unresolvedImports: Array<{ from: string; specifier: string }> = [];
  const externalDependencies = new Set<string>();

  for (const { file, path: from } of modules) {
    for (const specifier of collectModuleSpecifiers(file)) {
      if (!specifier.startsWith('.')) {
        const parts = specifier.split('/');
        externalDependencies.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
        continue;
      }
      const to = resolveRelativeModule(from, specifier, available);
      if (to) edges.push({ from, to });
      else unresolvedImports.push({ from, specifier });
    }
  }

  const cycles = findDependencyCycles([...available], edges);
  const imported = new Set(edges.map((edge) => edge.to));
  const entryCandidates = [...available].filter((file) => !imported.has(file));
  const findings = [
    ...unresolvedImports.map((item) => ({
      severity: 'warning',
      rule: 'unresolved-relative-import',
      file: item.from,
      detail: `Relative import '${item.specifier}' does not resolve to a file in the supplied workspace.`,
    })),
    ...cycles.map((cycle) => ({
      severity: 'warning',
      rule: 'dependency-cycle',
      files: cycle,
      detail: 'These modules form a circular dependency; consider extracting a shared contract or moving dependencies toward a lower-level module.',
    })),
  ];

  const report = {
    schema: 'codeonly-architecture-report/v1',
    mode: 'architecture',
    summary: {
      moduleCount: files.length,
      availableFileCount: allFiles.length,
      truncated: allFiles.length > files.length,
      relativeDependencyCount: edges.length,
      externalDependencyCount: externalDependencies.size,
      cycleCount: cycles.length,
      unresolvedImportCount: unresolvedImports.length,
      status: files.length === 0 ? 'No source files were provided.' : findings.length === 0 ? 'No local import cycles or unresolved relative imports detected in the supplied scope.' : `${findings.length} architecture finding(s) require review.`,
    },
    entryCandidates,
    modules: modules.map(({ file, path: modulePath }) => ({
      file: modulePath,
      language: file.language,
      imports: collectModuleSpecifiers(file),
    })),
    dependencies: edges,
    externalDependencies: [...externalDependencies].sort(),
    cycles,
    unresolvedImports,
    findings,
    limitations: 'The graph is inferred from the first 250 supplied files. Static import parsing currently covers JavaScript/TypeScript and Python; unsupported file types, dynamic loading, path aliases, generated files, and runtime dependency injection may not be represented.',
  };

  return {
    rawOutput: makeReportFile('architecture-report.json', report),
    intent: 'advanced_architecture_review',
    steps: [
      `Advanced skill: architecture review (${files.length} of ${allFiles.length} supplied modules)`,
      `Mapped ${edges.length} local dependency edge(s)`,
      `Found ${findings.length} architecture finding(s)`,
    ],
  };
}

export function synthesizeAdvancedSkill(params: {
  mode: AdvancedAnalysisMode;
  activeCode?: string;
  activeFilename?: string;
  language: string;
  projectFiles?: GeneratedFile[];
}): AdvancedSkillResult {
  if (params.mode === 'architecture') return createArchitectureReport(params);
  return createCodeReport(params.mode, params);
}
