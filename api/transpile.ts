import ts from 'typescript';

function parseBody(req: any): { code?: string } {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as { code?: string };
    } catch {
      return {};
    }
  }
  return req.body as { code?: string };
}

export default function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const body = parseBody(req);
    const code = String(body.code ?? '');
    const transpiled = ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        removeComments: false,
      },
    });
    return res.status(200).json({ js: transpiled.outputText });
  } catch (error) {
    return res.status(400).json({
      error: error instanceof Error ? error.message : 'Transpile failed',
    });
  }
}
