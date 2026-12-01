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

  if (!['javascript', 'js', 'typescript', 'ts', 'tsx', 'jsx'].includes(lang)) {
    return {
      kind: 'unsupported',
      logs: [
        {
          level: 'warn',
          text: `In-browser sandbox supports JavaScript, TypeScript, and HTML. Copy or download this ${language.toUpperCase()} file to run it locally.`,
        },
      ],
      durationMs: 0,
    };
  }

  let jsCode = code;
  if (['typescript', 'ts', 'tsx', 'jsx'].includes(lang)) {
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
    // Strip ESM export keywords so standalone worker executes cleanly
    jsCode = data.js.replace(/\bexport\s+(default\s+)?/g, '');
  } else {
    jsCode = jsCode.replace(/\bexport\s+(default\s+)?/g, '');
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
