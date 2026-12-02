import ts from 'typescript';
import { checkTypeScriptSemantics, type VirtualSourceFile } from './typeChecker.js';

export interface DiagnosticIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  line: number;
  rule: string;
  message: string;
  fixable: boolean;
}

export interface SymbolInfo {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type';
  line: number;
  params: Array<{ name: string; type: string }>;
  complexity: number;
}

export interface CodeAnalysis {
  language: string;
  lines: number;
  symbols: SymbolInfo[];
  totalComplexity: number;
  maintainabilityGrade: 'A' | 'B' | 'C' | 'D';
  issues: DiagnosticIssue[];
}

function estimateComplexity(node: ts.Node): number {
  let complexity = 1;
  function visit(n: ts.Node) {
    switch (n.kind) {
      case ts.SyntaxKind.IfStatement:
      case ts.SyntaxKind.ForStatement:
      case ts.SyntaxKind.ForInStatement:
      case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.WhileStatement:
      case ts.SyntaxKind.DoStatement:
      case ts.SyntaxKind.CaseClause:
      case ts.SyntaxKind.CatchClause:
      case ts.SyntaxKind.ConditionalExpression:
        complexity++;
        break;
      case ts.SyntaxKind.BinaryExpression: {
        const bin = n as ts.BinaryExpression;
        if (
          bin.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          bin.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          bin.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
        ) {
          complexity++;
        }
        break;
      }
    }
    ts.forEachChild(n, visit);
  }
  ts.forEachChild(node, visit);
  return complexity;
}

function analyzeJsTsAst(code: string, language: string): CodeAnalysis {
  const isTsx = language === 'tsx' || language === 'jsx';
  const sourceFile = ts.createSourceFile(
    isTsx ? 'file.tsx' : 'file.ts',
    code,
    ts.ScriptTarget.ES2022,
    true,
    isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const symbols: SymbolInfo[] = [];
  const issues: DiagnosticIssue[] = [];
  const lines = code.replace(/\r\n/g, '\n').split('\n');

  const getLine = (pos: number) =>
    sourceFile.getLineAndCharacterOfPosition(pos).line + 1;

  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      symbols.push({
        name: node.name.text,
        kind: 'function',
        line: getLine(node.getStart(sourceFile)),
        params: node.parameters.map((p) => ({
          name: p.name.getText(sourceFile),
          type: p.type ? p.type.getText(sourceFile) : 'unknown',
        })),
        complexity: estimateComplexity(node),
      });
    } else if (ts.isVariableStatement(node)) {
      const declList = node.declarationList;
      if ((declList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
        issues.push({
          id: `var-${getLine(node.getStart(sourceFile))}`,
          severity: 'warning',
          line: getLine(node.getStart(sourceFile)),
          rule: 'no-var',
          message: 'Function-scoped `var` detected; replace with `const` or `let`.',
          fixable: true,
        });
      }
      for (const decl of declList.declarations) {
        if (
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) &&
          ts.isIdentifier(decl.name)
        ) {
          symbols.push({
            name: decl.name.text,
            kind: 'function',
            line: getLine(decl.getStart(sourceFile)),
            params: decl.initializer.parameters.map((p) => ({
              name: p.name.getText(sourceFile),
              type: p.type ? p.type.getText(sourceFile) : 'unknown',
            })),
            complexity: estimateComplexity(decl.initializer),
          });
        }
      }
    } else if (ts.isClassDeclaration(node) && node.name) {
      symbols.push({
        name: node.name.text,
        kind: 'class',
        line: getLine(node.getStart(sourceFile)),
        params: [],
        complexity: estimateComplexity(node),
      });
    } else if (ts.isInterfaceDeclaration(node)) {
      symbols.push({
        name: node.name.text,
        kind: 'interface',
        line: getLine(node.getStart(sourceFile)),
        params: [],
        complexity: 1,
      });
    } else if (ts.isTypeAliasDeclaration(node)) {
      symbols.push({
        name: node.name.text,
        kind: 'type',
        line: getLine(node.getStart(sourceFile)),
        params: [],
        complexity: 1,
      });
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
        issues.push({
          id: `eq-${getLine(node.getStart(sourceFile))}`,
          severity: 'warning',
          line: getLine(node.getStart(sourceFile)),
          rule: 'eqeqeq',
          message: `Loose equality \`${node.operatorToken.getText(sourceFile)}\`; use strict equality.`,
          fixable: true,
        });
      }
      if (
        op === ts.SyntaxKind.LessThanEqualsToken &&
        node.right.getText(sourceFile).endsWith('.length')
      ) {
        issues.push({
          id: `bounds-${getLine(node.getStart(sourceFile))}`,
          severity: 'error',
          line: getLine(node.getStart(sourceFile)),
          rule: 'off-by-one-bounds',
          message: 'Possible off-by-one array access (`<= .length`); use `< .length`.',
          fixable: true,
        });
      }
      if (
        op === ts.SyntaxKind.EqualsToken &&
        node.left.getText(sourceFile).endsWith('.innerHTML')
      ) {
        issues.push({
          id: `xss-${getLine(node.getStart(sourceFile))}`,
          severity: 'error',
          line: getLine(node.getStart(sourceFile)),
          rule: 'no-inner-html',
          message: 'Direct `.innerHTML` assignment risks XSS; prefer `.textContent` or sanitize.',
          fixable: false,
        });
      }
    } else if (ts.isCallExpression(node)) {
      const exprText = node.expression.getText(sourceFile);
      if (exprText === 'eval' || exprText === 'Function') {
        issues.push({
          id: `eval-${getLine(node.getStart(sourceFile))}`,
          severity: 'error',
          line: getLine(node.getStart(sourceFile)),
          rule: 'no-eval',
          message: `Dynamic code execution via \`${exprText}()\` is a critical security risk.`,
          fixable: false,
        });
      }
      if (exprText === 'fetch' && !ts.isAwaitExpression(node.parent)) {
        const parentIsVarOrExpr =
          ts.isVariableDeclaration(node.parent) || ts.isExpressionStatement(node.parent);
        if (parentIsVarOrExpr) {
          issues.push({
            id: `await-${getLine(node.getStart(sourceFile))}`,
            severity: 'warning',
            line: getLine(node.getStart(sourceFile)),
            rule: 'require-await-fetch',
            message: 'Unawaited `fetch()` call; add `await` or handle Promise explicitly.',
            fixable: true,
          });
        }
      }
    } else if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      issues.push({
        id: `empty-catch-${getLine(node.getStart(sourceFile))}`,
        severity: 'warning',
        line: getLine(node.getStart(sourceFile)),
        rule: 'no-empty-catch',
        message: 'Empty `catch` block silently swallows errors.',
        fixable: false,
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  // Check syntax errors reported by TypeScript parser
  const parseDiagnostics = (sourceFile as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] })
    .parseDiagnostics ?? [];
  for (const diag of parseDiagnostics.slice(0, 5)) {
    issues.push({
      id: `syntax-${diag.start}`,
      severity: 'error',
      line: getLine(diag.start),
      rule: 'syntax-error',
      message: ts.flattenDiagnosticMessageText(diag.messageText, ' '),
      fixable: false,
    });
  }

  // Secret scanning across lines
  lines.forEach((lineText, idx) => {
    if (/(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"][A-Za-z0-9_\-]{12,}['"]/i.test(lineText)) {
      issues.push({
        id: `secret-${idx + 1}`,
        severity: 'error',
        line: idx + 1,
        rule: 'no-hardcoded-secrets',
        message: 'Potential hardcoded credential/API key detected; move to environment variables.',
        fixable: false,
      });
    }
  });

  const totalComplexity = symbols.reduce((acc, s) => acc + s.complexity, 0) || 1;
  const maxSymComplexity = Math.max(1, ...symbols.map((s) => s.complexity));
  const maintainabilityGrade =
    issues.some((i) => i.severity === 'error') || maxSymComplexity > 15
      ? 'D'
      : issues.length > 3 || maxSymComplexity > 10
        ? 'C'
        : issues.length > 0 || maxSymComplexity > 6
          ? 'B'
          : 'A';

  return {
    language,
    lines: lines.length,
    symbols,
    totalComplexity,
    maintainabilityGrade,
    issues,
  };
}

function analyzePython(code: string): CodeAnalysis {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const symbols: SymbolInfo[] = [];
  const issues: DiagnosticIssue[] = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const defMatch = line.match(/^\s*(?:async\s+)?def\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)/);
    if (defMatch) {
      const rawParams = defMatch[2]
        .split(',')
        .map((p) => p.trim())
        .filter((p) => p && p !== 'self' && p !== 'cls');
      symbols.push({
        name: defMatch[1],
        kind: 'function',
        line: lineNum,
        params: rawParams.map((p) => {
          const [namePart, typePart] = p.split(':').map((s) => s.trim());
          return {
            name: namePart.split('=')[0].trim(),
            type: typePart ? typePart.split('=')[0].trim() : 'Any',
          };
        }),
        complexity: 1,
      });
      if (/=\s*(\[\]|\{\})/.test(defMatch[2])) {
        issues.push({
          id: `py-mutable-default-${lineNum}`,
          severity: 'error',
          line: lineNum,
          rule: 'no-mutable-default',
          message: 'Mutable default argument (`[]` or `{}`) is shared across calls; use `None`.',
          fixable: true,
        });
      }
    }
    const clsMatch = line.match(/^\s*class\s+([a-zA-Z_]\w*)/);
    if (clsMatch) {
      symbols.push({
        name: clsMatch[1],
        kind: 'class',
        line: lineNum,
        params: [],
        complexity: 1,
      });
    }
    if (/==\s*None\b|!=\s*None\b/.test(line)) {
      issues.push({
        id: `py-none-${lineNum}`,
        severity: 'warning',
        line: lineNum,
        rule: 'is-none',
        message: 'Use `is None` / `is not None` instead of `== None` / `!= None`.',
        fixable: true,
      });
    }
    if (/\beval\s*\(|\bexec\s*\(/.test(line)) {
      issues.push({
        id: `py-eval-${lineNum}`,
        severity: 'error',
        line: lineNum,
        rule: 'no-eval-exec',
        message: 'Dynamic `eval()`/`exec()` execution poses code injection risk.',
        fixable: false,
      });
    }
    if (/except\s*:/.test(line)) {
      issues.push({
        id: `py-bare-except-${lineNum}`,
        severity: 'warning',
        line: lineNum,
        rule: 'no-bare-except',
        message: 'Bare `except:` catches SystemExit/KeyboardInterrupt; catch `Exception`.',
        fixable: false,
      });
    }
  });

  const totalComplexity = Math.max(1, symbols.length);
  const maintainabilityGrade = issues.some((i) => i.severity === 'error')
    ? 'D'
    : issues.length > 2
      ? 'C'
      : issues.length > 0
        ? 'B'
        : 'A';

  return {
    language: 'python',
    lines: lines.length,
    symbols,
    totalComplexity,
    maintainabilityGrade,
    issues,
  };
}

export function analyzeCode(
  code: string,
  language: string,
  options?: { filename?: string; projectFiles?: VirtualSourceFile[] }
): CodeAnalysis {
  const norm = language.toLowerCase();
  if (['typescript', 'ts', 'tsx', 'javascript', 'js', 'jsx'].includes(norm)) {
    const astResult = analyzeJsTsAst(code, norm);
    if (['typescript', 'ts', 'tsx'].includes(norm)) {
      const targetName = options?.filename || (norm === 'tsx' ? 'main.tsx' : 'main.ts');
      const virtualFiles: VirtualSourceFile[] = options?.projectFiles?.length
        ? options.projectFiles.map((f) =>
            f.filename === targetName ? { ...f, content: code } : f
          )
        : [{ filename: targetName, language: norm, content: code }];
      if (!virtualFiles.some((f) => f.filename === targetName)) {
        virtualFiles.unshift({ filename: targetName, language: norm, content: code });
      }
      const semanticIssues = checkTypeScriptSemantics(virtualFiles, targetName);
      const existingKeys = new Set(astResult.issues.map((i) => `${i.line}:${i.rule}`));
      for (const sIssue of semanticIssues) {
        if (!existingKeys.has(`${sIssue.line}:${sIssue.rule}`) && !astResult.issues.some((i) => i.line === sIssue.line && i.rule === 'syntax-error')) {
          astResult.issues.push(sIssue);
        }
      }
      const maxSymComplexity = Math.max(1, ...astResult.symbols.map((s) => s.complexity));
      astResult.maintainabilityGrade =
        astResult.issues.some((i) => i.severity === 'error') || maxSymComplexity > 15
          ? 'D'
          : astResult.issues.length > 3 || maxSymComplexity > 10
            ? 'C'
            : astResult.issues.length > 0 || maxSymComplexity > 6
              ? 'B'
              : 'A';
    }
    return astResult;
  }
  if (norm === 'python' || norm === 'py') {
    return analyzePython(code);
  }
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  return {
    language: norm,
    lines: lines.length,
    symbols: [],
    totalComplexity: 1,
    maintainabilityGrade: 'A',
    issues: [],
  };
}
