import type { GeneratedFile } from '../../src/core/types';

export interface SandboxExecutionResult {
  kind: 'console' | 'html' | 'unsupported';
  logs: Array<{ level: 'log' | 'warn' | 'error'; text: string }>;
  html?: string;
  durationMs: number;
  error?: string;
}

function formatArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  try {
    return JSON.stringify(arg, null, 2);
  } catch {
    return String(arg);
  }
}

function detectExportedComponentName(code: string): string | null {
  const fnMatch = code.match(/export\s+(?:default\s+)?function\s+([A-Z]\w*)/);
  if (fnMatch) return fnMatch[1];
  const constMatch = code.match(/export\s+(?:const|let)\s+([A-Z]\w*)\s*=/);
  if (constMatch) return constMatch[1];
  const plainFn = code.match(/function\s+([A-Z]\w*)/);
  return plainFn ? plainFn[1] : null;
}

function stripModuleSyntax(js: string): string {
  return js
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '')
    .replace(/^\s*export\s+default\s+/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '');
}

async function transpileTs(code: string): Promise<{ js?: string; error?: string }> {
  // Loaded lazily: TypeScript is ~3.6 MB, and running code is an explicit user
  // action, so it must not block the initial paint. Cached after first use.
  try {
    const ts = (await import('typescript')).default;
    const transpiled = ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        removeComments: false,
      },
    });
    return { js: transpiled.outputText };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'TypeScript transpilation failed' };
  }
}

function resolveRelativeFile(specifier: string, allFiles: GeneratedFile[]): GeneratedFile | undefined {
  const clean = specifier.replace(/^\.\//, '').replace(/\.(ts|tsx|js|jsx)$/, '');
  return allFiles.find((f) => {
    const base = f.filename.replace(/\.(ts|tsx|js|jsx)$/, '');
    return base === clean || f.filename === specifier || base.endsWith(`/${clean}`);
  });
}

async function bundleWithWorkspace(
  entryCode: string,
  entryLang: string,
  allFiles: GeneratedFile[]
): Promise<{ js?: string; error?: string; warnings?: string[] }> {
  const visited = new Set<string>();
  const orderedModules: string[] = [];
  const missingModules = new Set<string>();

  async function collect(code: string, lang: string) {
    const importRegex = /^\s*import\s+(?:type\s+)?[\s\S]*?from\s+['"](\.[^'"]+)['"];?\s*$/gm;
    let match: RegExpExecArray | null;
    while ((match = importRegex.exec(code)) !== null) {
      const spec = match[1];
      const dep = resolveRelativeFile(spec, allFiles);
      if (!dep) {
        // Inlined bundles cannot resolve a missing module; dropping the import
        // silently would surface later as a bare "x is not defined" error.
        missingModules.add(spec);
      } else if (!visited.has(dep.filename)) {
        visited.add(dep.filename);
        await collect(dep.content, dep.language);
      }
    }

    let js = code;
    if (['typescript', 'ts', 'tsx'].includes(lang.toLowerCase())) {
      const t = await transpileTs(code);
      if (t.error) throw new Error(t.error);
      js = t.js ?? '';
    }
    orderedModules.push(stripModuleSyntax(js));
  }

  try {
    await collect(entryCode, entryLang);
    const warnings = [...missingModules].map(
      (spec) => `Could not resolve relative import "${spec}" in the workspace; it was skipped.`
    );
    return { js: orderedModules.join('\n\n'), warnings };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Workspace bundling failed' };
  }
}

const TEST_HARNESS_PRELUDE = `
const __testResults = [];
const __suiteStack = [];
function describe(name, fn) {
  __suiteStack.push(name);
  try { fn(); } finally { __suiteStack.pop(); }
}
function it(name, fn) {
  const label = [...__suiteStack, name].join(' > ');
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      throw new Error('Async tests require await runner');
    }
    __testResults.push({ label, pass: true });
    console.log('✓ PASS: ' + label);
  } catch (err) {
    __testResults.push({ label, pass: false, err: err && err.message ? err.message : String(err) });
    console.error('✗ FAIL: ' + label + ' — ' + (err && err.message ? err.message : String(err)));
  }
}
const test = it;
function expect(actual) {
  return {
    toBe: (expected) => { if (!Object.is(actual, expected)) throw new Error('Expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); },
    toEqual: (expected) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); },
    toBeDefined: () => { if (actual === undefined) throw new Error('Expected value to be defined'); },
    toBeTruthy: () => { if (!actual) throw new Error('Expected truthy value'); },
    toBeFalsy: () => { if (actual) throw new Error('Expected falsy value'); },
    toContain: (item) => { if (!actual || typeof actual.includes !== 'function' || !actual.includes(item)) throw new Error('Expected to contain ' + JSON.stringify(item)); },
    toBeGreaterThan: (n) => { if (!(actual > n)) throw new Error('Expected ' + actual + ' > ' + n); },
    toThrow: () => {
      let threw = false;
      try { actual(); } catch { threw = true; }
      if (!threw) throw new Error('Expected function to throw');
    },
    not: {
      toBe: (expected) => { if (Object.is(actual, expected)) throw new Error('Expected not ' + JSON.stringify(expected)); },
      toThrow: () => {
        try { actual(); } catch (e) { throw new Error('Expected not to throw, threw: ' + (e && e.message ? e.message : e)); }
      },
    },
  };
}
`;

async function runPythonInSandbox(code: string, started: number): Promise<SandboxExecutionResult> {
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <style>
    body { margin: 0; padding: 12px; background: #09090b; color: #6ee7b7; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.5; }
    .err { color: #fb7185; white-space: pre-wrap; }
    .status { color: #71717a; margin-bottom: 6px; }
    pre { margin: 0; white-space: pre-wrap; }
  </style>
  <script src="https://cdn.jsdelivr.net/pyodide/v0.27.2/full/pyodide.js"></script>
</head>
<body>
  <div id="status" class="status">Initializing Python runtime (Pyodide)...</div>
  <pre id="out"></pre>
  <script>
    (async () => {
      const statusEl = document.getElementById('status');
      const outEl = document.getElementById('out');
      if (typeof loadPyodide !== 'function') {
        statusEl.className = 'err';
        statusEl.textContent = 'Python runtime unavailable offline. Copy or download this .py file to run locally.';
        return;
      }
      try {
        const pyodide = await loadPyodide();
        let output = '';
        pyodide.setStdout({ batched: (msg) => { output += msg + '\\n'; } });
        pyodide.setStderr({ batched: (msg) => { output += '[stderr] ' + msg + '\\n'; } });
        statusEl.textContent = 'Python 3 (Pyodide) output:';
        const result = await pyodide.runPythonAsync(${JSON.stringify(code)});
        if (result !== undefined && result !== null) {
          output += '=> ' + String(result);
        }
        outEl.textContent = output || '(executed with no stdout)';
      } catch (err) {
        statusEl.className = 'err';
        statusEl.textContent = String(err);
      }
    })();
  </script>
</body>
</html>`;

  return {
    kind: 'html',
    logs: [],
    html,
    durationMs: Math.round(performance.now() - started),
  };
}

async function runSqlInSandbox(code: string, started: number): Promise<SandboxExecutionResult> {
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <style>
    body { margin: 0; padding: 12px; background: #09090b; color: #e4e4e7; font-family: ui-monospace, monospace; font-size: 12px; }
    .status { color: #34d399; margin-bottom: 8px; }
    .err { color: #fb7185; white-space: pre-wrap; }
    table { border-collapse: collapse; margin: 8px 0 14px; width: 100%; }
    th, td { border: 1px solid #27272a; padding: 5px 8px; text-align: left; }
    th { background: #18181b; color: #6ee7b7; }
  </style>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.12.0/sql-wasm.js"></script>
</head>
<body>
  <div id="status" class="status">Initializing SQLite WASM sandbox...</div>
  <div id="out"></div>
  <script>
    (async () => {
      const statusEl = document.getElementById('status');
      const outEl = document.getElementById('out');
      if (typeof initSqlJs !== 'function') {
        statusEl.className = 'err';
        statusEl.textContent = 'SQLite WASM runtime unavailable offline.';
        return;
      }
      try {
        const SQL = await initSqlJs({
          locateFile: (file) => 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.12.0/' + file
        });
        const db = new SQL.Database();
        const sqlText = ${JSON.stringify(code)}
          .replace(/SERIAL\\s+PRIMARY\\s+KEY/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
          .replace(/BIGSERIAL\\s+PRIMARY\\s+KEY/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
          .replace(/TIMESTAMPTZ/gi, 'TEXT')
          .replace(/NUMERIC\\([^)]+\\)/gi, 'REAL')
          .replace(/VARCHAR\\([^)]+\\)/gi, 'TEXT')
          .replace(/NOW\\(\\)/gi, 'CURRENT_TIMESTAMP');
        const results = db.exec(sqlText);
        statusEl.textContent = 'SQLite execution succeeded (' + results.length + ' result set(s)):';
        if (results.length === 0) {
          outEl.innerHTML = '<div style="color:#a1a1aa">Schema/statements executed with 0 returned rows. Add a SELECT query to inspect rows.</div>';
        } else {
          for (const res of results) {
            const table = document.createElement('table');
            const thead = '<tr>' + res.columns.map(c => '<th>' + c + '</th>').join('') + '</tr>';
            const tbody = res.values.map(row => '<tr>' + row.map(v => '<td>' + String(v ?? 'NULL') + '</td>').join('') + '</tr>').join('');
            table.innerHTML = thead + tbody;
            outEl.appendChild(table);
          }
        }
      } catch (err) {
        statusEl.className = 'err';
        statusEl.textContent = 'SQL Error: ' + String(err);
      }
    })();
  </script>
</body>
</html>`;

  return {
    kind: 'html',
    logs: [],
    html,
    durationMs: Math.round(performance.now() - started),
  };
}

export async function runInBrowserSandbox(
  code: string,
  language: string,
  allFiles: GeneratedFile[] = []
): Promise<SandboxExecutionResult> {
  const started = performance.now();
  const lang = language.toLowerCase();

  if (lang === 'html' || (code.trim().startsWith('<') && /<\/?(html|div|body|svg|script)/i.test(code))) {
    return {
      kind: 'html',
      logs: [],
      html: code,
      durationMs: Math.round(performance.now() - started),
    };
  }

  if (lang === 'python' || lang === 'py') {
    return runPythonInSandbox(code, started);
  }

  if (lang === 'sql') {
    return runSqlInSandbox(code, started);
  }

  if (lang === 'tsx' || lang === 'jsx') {
    const transpiled = await transpileTs(code);
    if (transpiled.error) {
      return {
        kind: 'console',
        logs: [],
        error: transpiled.error,
        durationMs: Math.round(performance.now() - started),
      };
    }
    const compName = detectExportedComponentName(code) ?? 'App';
    const cleanedJs = stripModuleSyntax(transpiled.js ?? '');

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-zinc-950 text-zinc-100 p-4 min-h-screen">
  <div id="root"></div>
  <script type="module">
    import React, { useState, useEffect, useMemo, useRef, useCallback, useReducer, useContext, useId } from 'https://esm.sh/react@19';
    import { createRoot } from 'https://esm.sh/react-dom/client@19';
    window.React = React;
    window.useState = useState;
    window.useEffect = useEffect;
    window.useMemo = useMemo;
    window.useRef = useRef;
    window.useCallback = useCallback;
    window.useReducer = useReducer;
    window.useContext = useContext;
    window.useId = useId;
    try {
      ${cleanedJs}
      const Target = typeof ${compName} !== 'undefined' ? ${compName} : null;
      if (Target) {
        createRoot(document.getElementById('root')).render(React.createElement(Target));
      } else {
        document.getElementById('root').innerHTML = '<pre style="color:#f87171">No React component found to mount.</pre>';
      }
    } catch (err) {
      document.getElementById('root').innerHTML = '<pre style="color:#f87171">' + String(err) + '</pre>';
    }
  </script>
</body>
</html>`;

    return {
      kind: 'html',
      logs: [],
      html,
      durationMs: Math.round(performance.now() - started),
    };
  }

  if (!['javascript', 'js', 'typescript', 'ts'].includes(lang)) {
    return {
      kind: 'unsupported',
      logs: [
        {
          level: 'warn',
          text: `In-browser sandbox supports JavaScript, TypeScript, React (TSX/JSX), Python, SQL, and HTML. Copy or export ZIP to run ${language.toUpperCase()} locally.`,
        },
      ],
      durationMs: 0,
    };
  }

  const bundled = await bundleWithWorkspace(code, lang, allFiles);
  if (bundled.error) {
    return {
      kind: 'console',
      logs: [],
      error: bundled.error,
      durationMs: Math.round(performance.now() - started),
    };
  }

  const isTestSuite = /\b(describe|it|test)\s*\(/.test(code) && /\bexpect\s*\(/.test(code);
  const bundleWarnings = bundled.warnings ?? [];
  const runnableJs = isTestSuite
    ? `${TEST_HARNESS_PRELUDE}\n${bundled.js ?? ''}\nconst __passed = __testResults.filter(t => t.pass).length;\nconsole.log('---\\nTest Summary: ' + __passed + '/' + __testResults.length + ' passed');`
    : (bundled.js ?? '');

  const workerScript = `
    const logs = [];
    const serialize = (val) => {
      if (typeof val === 'string') return val;
      try { return JSON.stringify(val); } catch { return String(val); }
    };
    const console = {
      log: (...args) => logs.push({ level: 'log', text: args.map(serialize).join(' ') }),
      warn: (...args) => logs.push({ level: 'warn', text: args.map(serialize).join(' ') }),
      error: (...args) => logs.push({ level: 'error', text: args.map(serialize).join(' ') }),
      info: (...args) => logs.push({ level: 'log', text: args.map(serialize).join(' ') }),
    };
    try {
      const fn = new Function('console', ${JSON.stringify(runnableJs)});
      const result = fn(console);
      if (result !== undefined) {
        logs.push({ level: 'log', text: '=> ' + serialize(result) });
      }
      self.postMessage({ ok: true, logs });
    } catch (err) {
      self.postMessage({ ok: false, logs, error: err && err.message ? err.message : String(err) });
    }
  `;

  return new Promise((resolve) => {
    const blob = new Blob([workerScript], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);

    const timer = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({
        kind: 'console',
        logs: [],
        error: 'Execution timed out after 2500ms (possible infinite loop).',
        durationMs: Math.round(performance.now() - started),
      });
    }, 2500);

    worker.onmessage = (e) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      const payload = e.data as {
        ok: boolean;
        logs: Array<{ level: 'log' | 'warn' | 'error'; text: string }>;
        error?: string;
      };
      resolve({
        kind: 'console',
        logs: [
          ...bundleWarnings.map((text) => ({ level: 'warn' as const, text })),
          ...(payload.logs.length > 0
            ? payload.logs
            : payload.ok
              ? [{ level: 'log' as const, text: formatArg('(executed with no console output)') }]
              : []),
        ],
        error: payload.error,
        durationMs: Math.round(performance.now() - started),
      });
    };

    worker.onerror = (err) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({
        kind: 'console',
        logs: [],
        error: err.message || 'Runtime error in sandbox',
        durationMs: Math.round(performance.now() - started),
      });
    };
  });
}
