import { analyzeCode } from '../src/core/index.js';

function parseBody(req: any): { code?: string; language?: string } {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as { code?: string; language?: string };
    } catch {
      return {};
    }
  }
  return req.body as { code?: string; language?: string };
}

export default function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const body = parseBody(req);
  const analysis = analyzeCode(String(body.code ?? ''), String(body.language ?? 'typescript'));
  return res.status(200).json(analysis);
}
