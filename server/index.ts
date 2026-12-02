import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { importFromGitHub } from '../src/core/githubImport.js';
import { analyzeReferenceRepository } from '../src/core/referenceRepo.js';
import { messageForError, statusForError } from '../src/core/errors.js';
import { analyzeCode, DEFAULT_MODELS, evaluateGuardrail, runChatAssistant, runCodeOnlyAI } from '../src/core/index.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';
import { parseChatRequest, parseGenerateRequest, parseReferenceRepoRequest } from '../src/core/validation.js';

const PORT = Number(process.env.PORT || 5173);
const IS_PROD = process.env.NODE_ENV === 'production';

async function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      engine: 'Project AI',
      capabilities: ['general-chat', 'guarded-code-generation', 'code-analysis', 'reference-repo-concepts'],
      providers: Object.keys(DEFAULT_MODELS),
      defaultModels: DEFAULT_MODELS,
      envKeysConfigured: {
        openai: Boolean(process.env.OPENAI_API_KEY),
        anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
        gemini: Boolean(process.env.GEMINI_API_KEY),
      },
    });
  });

  app.post('/api/guardrail', (req, res) => {
    try {
      const body = parseGenerateRequest({ ...req.body, prompt: String(req.body?.prompt ?? '') });
      const result = evaluateGuardrail({
        prompt: body.prompt,
        activeCode: body.activeCode,
        history: body.history,
        explicitMode: body.mode,
        explicitLanguage: body.language,
      });
      return res.json(result);
    } catch (error) {
      return res.status(statusForError(error, 400)).json({ error: messageForError(error) });
    }
  });

  app.post('/api/analyze', (req, res) => {
    try {
      const raw = req.body ?? {};
      const code = typeof raw.code === 'string' ? raw.code : '';
      const language = typeof raw.language === 'string' && raw.language ? raw.language : 'typescript';
      const filename = typeof raw.filename === 'string' ? raw.filename : undefined;
      const projectFiles = Array.isArray(raw.projectFiles)
        ? raw.projectFiles.filter(
            (file: unknown): file is { filename: string; language: string; content: string } =>
              Boolean(file) &&
              typeof (file as { filename?: unknown }).filename === 'string' &&
              typeof (file as { content?: unknown }).content === 'string'
          )
        : undefined;
      return res.json(analyzeCode(code, language, { filename, projectFiles }));
    } catch (error) {
      return res.status(400).json({ error: messageForError(error, 'Analysis failed') });
    }
  });

  app.post('/api/reference-repo', async (req, res) => {
    const rl = checkRateLimit(`ref:${getClientIp(req)}`, 20, 60_000);
    if (!rl.allowed) {
      return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
    }
    try {
      const request = parseReferenceRepoRequest(req.body);
      const result = await analyzeReferenceRepository(request);
      return res.json(result);
    } catch (error) {
      return res
        .status(statusForError(error, 400))
        .json({ error: messageForError(error, 'Reference repository analysis failed') });
    }
  });

  app.post('/api/import-github', async (req, res) => {
    const rl = checkRateLimit(`gh:${getClientIp(req)}`, 20, 60_000);
    if (!rl.allowed) {
      return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
    }
    try {
      const url = req.body?.url;
      if (!url || typeof url !== 'string') {
        return res.status(400).json({ error: 'Invalid payload: url string is required.' });
      }
      const result = await importFromGitHub(url);
      return res.json(result);
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'GitHub import failed' });
    }
  });

  /**
   * Server-Sent Events stream of generation progress.
   *
   * A generate call can legitimately take a minute (context selection, a model
   * round-trip, self-repair rounds). Without progress the UI shows an opaque
   * spinner; this reports each real stage as it happens. The final event carries
   * the complete GenerateResponse, so the stream is additive — a client that
   * ignores it still gets everything.
   */
  app.post('/api/generate/stream', async (req, res) => {
    const rl = checkRateLimit(`gen:${getClientIp(req)}`, 60, 60_000);
    if (!rl.allowed) {
      return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
    }

    let body: unknown;
    try {
      body = parseGenerateRequest(req.body);
    } catch (error) {
      // Fail before switching to SSE so the client still gets a clean JSON error.
      return res
        .status(statusForError(error, 400))
        .json({ error: messageForError(error) });
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Keep proxies from closing an idle connection during a long repair round.
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);

    try {
      send('stage', { stage: 'accepted', message: 'Request accepted' });
      const result = await runCodeOnlyAI(body as Parameters<typeof runCodeOnlyAI>[0], {
        onStage: (stage) => send('stage', stage),
      });
      send('result', result);
      send('done', { ok: true });
    } catch (error) {
      send('error', { error: messageForError(error), status: statusForError(error, 502) });
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  app.post('/api/generate', async (req, res) => {
    const rl = checkRateLimit(`gen:${getClientIp(req)}`, 60, 60_000);
    if (!rl.allowed) {
      return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
    }
    try {
      const body = parseGenerateRequest(req.body);
      const result = await runCodeOnlyAI(body);
      return res.json(result);
    } catch (error) {
      return res
        .status(statusForError(error, error instanceof SyntaxError ? 400 : 502))
        .json({ error: messageForError(error) });
    }
  });

  app.post('/api/chat', async (req, res) => {
    const rl = checkRateLimit(`chat:${getClientIp(req)}`, 60, 60_000);
    if (!rl.allowed) {
      return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
    }
    try {
      const body = parseChatRequest(req.body);
      const result = await runChatAssistant(body);
      return res.json(result);
    } catch (error) {
      return res
        .status(statusForError(error, error instanceof SyntaxError ? 400 : 502))
        .json({ error: messageForError(error) });
    }
  });

  app.post('/api/transpile', (req, res) => {
    try {
      const code = String(req.body?.code ?? '');
      const transpiled = ts.transpileModule(code, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
          removeComments: false,
        },
      });
      res.json({ js: transpiled.outputText });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Transpile failed' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Unknown API route.' });
  });

  if (IS_PROD) {
    const distDir = path.resolve(import.meta.dirname, '../dist/client');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      configFile: path.resolve(import.meta.dirname, '../vite.config.ts'),
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    app.use(async (req, res, next) => {
      try {
        const htmlPath = path.resolve(import.meta.dirname, '../client/index.html');
        let html = fs.readFileSync(htmlPath, 'utf-8');
        html = await vite.transformIndexHtml(req.originalUrl, html);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        next(e);
      }
    });
  }

  return app;
}

createApp().then((app) => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Project AI] Server listening on http://0.0.0.0:${PORT}`);
  });
});
