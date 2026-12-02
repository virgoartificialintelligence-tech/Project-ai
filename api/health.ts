import { DEFAULT_MODELS } from '../src/core/index.js';

export default function handler(_req: any, res: any) {
  res.status(200).json({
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
}
