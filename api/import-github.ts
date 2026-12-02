import { importFromGitHub } from '../src/core/githubImport.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';

function parseBody(req: any): { url?: string } {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as { url?: string };
    } catch {
      return {};
    }
  }
  return req.body as { url?: string };
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const rl = checkRateLimit(`gh:${getClientIp(req)}`, 20, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
  }
  try {
    const body = parseBody(req);
    if (!body?.url || typeof body.url !== 'string') {
      return res.status(400).json({ error: 'Invalid payload: url string is required.' });
    }
    const result = await importFromGitHub(body.url);
    return res.status(200).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'GitHub import failed';
    return res.status(400).json({ error: message });
  }
}
