import { evaluateGuardrail } from '../src/core/index.js';
import type { GenerateRequest } from '../src/core/types.js';

function parseBody(req: any): Partial<GenerateRequest> {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Partial<GenerateRequest>;
    } catch {
      return {};
    }
  }
  return req.body as Partial<GenerateRequest>;
}

export default function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const body = parseBody(req);
  const result = evaluateGuardrail({
    prompt: String(body.prompt ?? ''),
    activeCode: body.activeCode,
    history: body.history,
    explicitMode: body.mode,
    explicitLanguage: body.language,
  });
  return res.status(200).json(result);
}
