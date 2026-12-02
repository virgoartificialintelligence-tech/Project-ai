import { messageForError, statusForError } from '../src/core/errors.js';
import { runChatAssistant } from '../src/core/index.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';
import { parseChatRequest } from '../src/core/validation.js';

function parseBody(req: any): unknown {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body;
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
    const body = parseChatRequest(parseBody(req));
    const result = await runChatAssistant(body);
    return res.status(200).json(result);
  } catch (error) {
    return res.status(statusForError(error, 502)).json({ error: messageForError(error) });
  }
}
