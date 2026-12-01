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

export async function runInBrowserSandbox(
  code: string,
  language: string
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

  if (lang === 'tsx' || lang === 'jsx') {
    const res = await fetch('/api/transpile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        kind: 'console',
        logs: [],
        error: data.error || 'TSX transpilation failed',
        durationMs: Math.round(performance.now() - started),
      };
    }
    const data = (await res.json()) as { js: string };
    const compName = detectExportedComponentName(code) ?? 'App';
    const cleanedJs = stripModuleSyntax(data.js);

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-zinc-950 text-zinc-100 p-4 min-h-screen">
  <div id="root"></div>
  <script type="module">
    import React, { useState, useEffect, useMemo, useRef, useCallback } from 'https://esm.sh/react@19';
    import { createRoot } from 'https://esm.sh/react-dom/client@19';
    window.React = React;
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
          text: `In-browser sandbox supports JavaScript, TypeScript, Python, React (TSX/JSX), and HTML. Copy or download this ${language.toUpperCase()} file to run it locally.`,
        },
      ],
      durationMs: 0,
    };
  }

  let jsCode = code;
  if (lang === 'typescript' || lang === 'ts') {
    const res = await fetch('/api/transpile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        kind: 'console',
        logs: [],
        error: data.error || 'TypeScript transpilation failed',
        durationMs: Math.round(performance.now() - started),
      };
    }
    const data = (await res.json()) as { js: string };
    jsCode = stripModuleSyntax(data.js);
  } else {
    jsCode = stripModuleSyntax(jsCode);
  }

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
      const fn = new Function('console', ${JSON.stringify(jsCode)});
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
        logs:
          payload.logs.length > 0
            ? payload.logs
            : payload.ok
              ? [{ level: 'log', text: formatArg('(executed with no console output)') }]
              : [],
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
