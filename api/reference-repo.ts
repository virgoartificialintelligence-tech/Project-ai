import { analyzeReferenceRepository } from '../src/core/referenceRepo.js';
import { messageForError, statusForError } from '../src/core/errors.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';
import { parseReferenceRepoRequest } from '../src/core/validation.js';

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
  const rl = checkRateLimit(`ref:${getClientIp(req)}`, 20, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
  }
  try {
    const request = parseReferenceRepoRequest(parseBody(req));
    const result = await analyzeReferenceRepository(request);
    return res.status(200).json(result);
  } catch (error) {
    return res.status(statusForError(error, 400)).json({ error: messageForError(error) });
  }
}