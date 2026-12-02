import { messageForError, statusForError } from '../src/core/errors.js';
import { runCodeOnlyAI } from '../src/core/index.js';
import { checkRateLimit, getClientIp } from '../src/core/rateGuard.js';
import { parseGenerateRequest } from '../src/core/validation.js';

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

/**
 * Server-Sent Events variant of /api/generate for the Vercel deployment.
 *
 * Reports each real pipeline stage while the request runs, then the complete
 * response. Additive: clients that do not read the stream can still use
 * /api/generate. Validation failures return JSON before the stream starts.
 */
export const config = { maxDuration: 300 };

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const rl = checkRateLimit(`gen:${getClientIp(req)}`, 60, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Rate limit exceeded. Retry in ${rl.resetInSec}s.` });
  }

  let body: unknown;
  try {
    body = parseGenerateRequest(parseBody(req));
  } catch (error) {
    return res.status(statusForError(error, 400)).json({ error: messageForError(error) });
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
}
