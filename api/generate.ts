import { runCodeOnlyAI } from '../src/core/index.js';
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

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const body = parseBody(req) as GenerateRequest;
    if (!body || typeof body.prompt !== 'string') {
      return res.status(400).json({ error: 'Invalid payload: prompt string is required.' });
    }
    const result = await runCodeOnlyAI(body);
    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected server error';
    return res.status(502).json({ error: message });
  }
}
