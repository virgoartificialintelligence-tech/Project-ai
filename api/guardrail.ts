import { messageForError, statusForError } from '../src/core/errors.js';
import { evaluateGuardrail } from '../src/core/index.js';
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

export default function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const body = parseGenerateRequest(parseBody(req));
    const result = evaluateGuardrail({
      prompt: body.prompt,
      activeCode: body.activeCode,
      history: body.history,
      explicitMode: body.mode,
      explicitLanguage: body.language,
    });
    return res.status(200).json(result);
  } catch (error) {
    return res.status(statusForError(error, 400)).json({ error: messageForError(error) });
  }
}
