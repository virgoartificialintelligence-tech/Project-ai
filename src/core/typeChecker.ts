import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { DiagnosticIssue } from './analyzer.js';

export interface VirtualSourceFile {
  filename: string;
  language: string;
  content: string;
}

const NODE_AMBIENT_SHIM = `
declare var process: { env: Record<string, string | undefined>; exit(code?: number): never; argv: string[] };
declare var Buffer: { from(input: unknown, enc?: string): { toString(enc?: string): string; length: number } };
declare var require: (id: string) => any;
`;

const libSourceCache = new Map<string, ts.SourceFile>();
let cachedLibDir: string | null = null;

function getLibDir(options: ts.CompilerOptions): string {
  if (!cachedLibDir) {
    cachedLibDir = path.dirname(ts.getDefaultLibFilePath(options));
  }
  return cachedLibDir;
}

function getLibSourceFile(
  fileName: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  libDir: string
): ts.SourceFile | undefined {
  const base = path.basename(fileName);
  if (!base.startsWith('lib.') || !base.endsWith('.d.ts')) return undefined;
  const fullPath = path.join(libDir, base);
  const cached = libSourceCache.get(fullPath);
  if (cached) return cached;
  if (!fs.existsSync(fullPath)) return undefined;
  const text = fs.readFileSync(fullPath, 'utf8');
  const sf = ts.createSourceFile(fullPath, text, languageVersion);
  libSourceCache.set(fullPath, sf);
  return sf;
}

export function checkTypeScriptSemantics(
  inputFiles: VirtualSourceFile[],
  targetFilename?: string
): DiagnosticIssue[] {
  const tsFiles = inputFiles.filter((f) =>
    ['typescript', 'ts', 'tsx'].includes(f.language.toLowerCase())
  );
  if (tsFiles.length === 0) return [];

  const virtualRoot = '/virtual';
  const fileMap = new Map<string, string>();
  const rootNames: string[] = [`${virtualRoot}/__node_globals.d.ts`];
  fileMap.set(`${virtualRoot}/__node_globals.d.ts`, NODE_AMBIENT_SHIM);

  for (const f of tsFiles) {
    const cleanName = f.filename.replace(/^\/+/, '');
    const ext = path.extname(cleanName) || (f.language === 'tsx' ? '.tsx' : '.ts');
    const normalized = path.extname(cleanName) ? cleanName : `${cleanName}${ext}`;
    const fullVirtualPath = `${virtualRoot}/${normalized}`;
    fileMap.set(fullVirtualPath, f.content);
    rootNames.push(fullVirtualPath);
  }

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: false,
    noImplicitAny: false,
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    types: [],
    typeRoots: [],
    lib: ['lib.es2022.full.d.ts', 'lib.dom.d.ts'],
  };

  let libDir = '';
  try {
    libDir = getLibDir(options);
  } catch {
    return [];
  }

  const host: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      const code = fileMap.get(fileName);
      if (code !== undefined) {
        return ts.createSourceFile(fileName, code, languageVersion);
      }
      return getLibSourceFile(fileName, languageVersion, libDir);
    },
    getDefaultLibFileName: () => 'lib.es2022.full.d.ts',
    writeFile: () => {},
    getCurrentDirectory: () => virtualRoot,
    getDirectories: () => [],
    fileExists: (fileName) => {
      if (fileMap.has(fileName)) return true;
      const base = path.basename(fileName);
      return base.startsWith('lib.') && fs.existsSync(path.join(libDir, base));
    },
    readFile: (fileName) => {
      const code = fileMap.get(fileName);
      if (code !== undefined) return code;
      const base = path.basename(fileName);
      const fullPath = path.join(libDir, base);
      return base.startsWith('lib.') && fs.existsSync(fullPath)
        ? fs.readFileSync(fullPath, 'utf8')
        : undefined;
    },
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };

  try {
    const program = ts.createProgram(rootNames, options, host);
    const allDiags = [
      ...program.getSyntacticDiagnostics(),
      ...program.getSemanticDiagnostics(),
    ];

    const targetPath = targetFilename
      ? `${virtualRoot}/${targetFilename.replace(/^\/+/, '')}`
      : null;

    const issues: DiagnosticIssue[] = [];
    for (const diag of allDiags) {
      if (!diag.file || !fileMap.has(diag.file.fileName)) continue;
      if (diag.file.fileName.endsWith('__node_globals.d.ts')) continue;
      if (targetPath && diag.file.fileName !== targetPath) continue;

      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      // Ignore external npm/node module resolution errors
      if (diag.code === 2307 || diag.code === 2792) {
        const modMatch = msg.match(/Cannot find module '([^']+)'/);
        if (modMatch && !modMatch[1].startsWith('.')) {
          continue;
        }
      }
      // Ignore standalone React/JSX namespace noise when React types aren't installed in virtual root
      if (
        diag.code === 2875 ||
        diag.code === 7026 ||
        (diag.code === 2304 && /\b(React|JSX)\b/.test(msg)) ||
        (diag.code === 2503 && /\bReact\b/.test(msg))
      ) {
        continue;
      }


      const pos = diag.file.getLineAndCharacterOfPosition(diag.start ?? 0);
      const line = pos.line + 1;
      issues.push({
        id: `ts-${diag.code}-${line}-${pos.character}`,
        line,
        severity: diag.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
        rule: `ts-${diag.code}`,
        message: msg,
        fixable: false,
      });
    }

    // Keep syntactic (error) diagnostics ahead of less actionable warnings, then
    // cap the list so analysis payloads stay small.
    const ranked = issues.sort((a, b) => {
      const rank = (issue: DiagnosticIssue) => (issue.severity === 'error' ? 0 : 1);
      return rank(a) - rank(b) || a.line - b.line;
    });
    return ranked.slice(0, 25);
  } catch {
    return [];
  }
}
