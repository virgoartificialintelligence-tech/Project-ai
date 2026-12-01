import { analyzeCode } from '../src/core/index.js';
import type { VirtualSourceFile } from '../src/core/typeChecker.js';

function parseBody(req: any): {
  code?: string;
  language?: string;
  filename?: string;
  projectFiles?: VirtualSourceFile[];
} {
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
  const body = parseBody(req);
  const analysis = analyzeCode(String(body.code ?? ''), String(body.language ?? 'typescript'), {
    filename: body.filename,
    projectFiles: body.projectFiles,
  });
  return res.status(200).json(analysis);
}
