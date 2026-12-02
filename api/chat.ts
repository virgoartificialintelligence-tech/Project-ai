import { runChatAssistant } from '../src/core/index.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';
import type { ChatRequest } from '../src/core/types.js';

function parseBody(req: any): Partial<ChatRequest> {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Partial<ChatRequest>;
    } catch {
      return {};
    }
  }
  return req.body as Partial<ChatRequest>;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const rl = checkRateLimit(`chat:${getClientIp(req)}`, 60, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
  }

  try {
    const body = parseBody(req) as ChatRequest;
    if (!body || typeof body.prompt !== 'string') {
      return res.status(400).json({ error: 'Invalid payload: prompt string is required.' });
    }
    if (body.prompt.length > 24_000) {
      return res.status(413).json({ error: 'Message exceeds 24KB limit.' });
    }
    const result = await runChatAssistant(body);
    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected server error';
    return res.status(502).json({ error: message });
  }
}
