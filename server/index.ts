import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { importFromGitHub } from '../src/core/githubImport.js';
import { messageForError, statusForError } from '../src/core/errors.js';
import { analyzeCode, DEFAULT_MODELS, evaluateGuardrail, runChatAssistant, runCodeOnlyAI } from '../src/core/index.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';
import { parseChatRequest, parseGenerateRequest } from '../src/core/validation.js';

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
      capabilities: ['general-chat', 'guarded-code-generation', 'code-analysis'],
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
