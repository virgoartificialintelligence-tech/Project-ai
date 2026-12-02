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

function isLoopNode(node: ts.Node): boolean {
  return ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node);
}

function containsNestedLoop(node: ts.Node): boolean {
  let found = false;
  const visit = (child: ts.Node) => {
    if (isLoopNode(child)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(child)) return;
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return found;
}

function enclosingLoop(node: ts.Node): ts.Node | null {
  let parent = node.parent;
  while (parent && !ts.isFunctionLike(parent)) {
    if (isLoopNode(parent)) return parent;
    parent = parent.parent;
  }
  return null;
}

function hasHardcodedSecret(line: string): boolean {
  return /(?:api[_-]?key|secret|password|token|private[_-]?key)\s*[:=]\s*['\"][^'\"]{12,}['\"]/i.test(line) ||
    /\bAKIA[0-9A-Z]{16}\b/.test(line) ||
    /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/.test(line);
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
    if (isLoopNode(node) && containsNestedLoop(node)) {
      issues.push({
        id: `nested-loop-${getLine(node.getStart(sourceFile))}`,
        severity: 'warning',
        line: getLine(node.getStart(sourceFile)),
        rule: 'nested-loop',
        message: 'Nested iteration may scale with the product of both input sizes; consider an indexed lookup or precomputation when inputs are large.',
        fixable: false,
      });
    }
    if (ts.isAwaitExpression(node) && enclosingLoop(node)) {
      issues.push({
        id: `await-in-loop-${getLine(node.getStart(sourceFile))}`,
        severity: 'warning',
        line: getLine(node.getStart(sourceFile)),
        rule: 'await-in-loop',
        message: 'Await inside a loop serializes iterations; if work is independent, consider bounded concurrency.',
        fixable: false,
      });
    }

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
      // `var` declared directly in a for-loop initializer is intentional loop
      // scoping and only triggers a false "var in loop" warning; skip it.
      const parent = node.parent as ts.Node | undefined;
      const insideForInitializer =
        parent !== undefined &&
        (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent));
      if ((declList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0 && !insideForInitializer) {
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
        ts.isPropertyAccessExpression(node.right) &&
        node.right.name.text === 'length'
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
      if (
        op === ts.SyntaxKind.EqualsToken &&
        (/(?:\.__proto__|\[['"`]__proto__['"`]\]|\.constructor\.prototype)/.test(node.left.getText(sourceFile)))
      ) {
        issues.push({
          id: `proto-pollution-${getLine(node.getStart(sourceFile))}`,
          severity: 'error',
          line: getLine(node.getStart(sourceFile)),
          rule: 'prototype-pollution',
          message: 'Mutating `__proto__` or `constructor.prototype` risks prototype pollution across object instances.',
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

      const isSqlSink =
        /(?:query|execute|exec|execSync|prepare)$/i.test(exprText) ||
        /^(?:db|client|pool|conn|connection|sql|database|knex|tx)?.raw$/i.test(exprText);
      if (isSqlSink && node.arguments[0]) {
        const queryArg = node.arguments[0];
        const queryText = queryArg.getText(sourceFile);
        const isSql = /\b(select|insert|update|delete|replace)\b/i.test(queryText);
        const interpolated =
          (ts.isTemplateExpression(queryArg) && queryArg.templateSpans.length > 0) ||
          (ts.isBinaryExpression(queryArg) && queryArg.operatorToken.kind === ts.SyntaxKind.PlusToken);
        if (isSql && interpolated) {
          issues.push({
            id: `sql-injection-${getLine(node.getStart(sourceFile))}`,
            severity: 'error',
            line: getLine(node.getStart(sourceFile)),
            rule: 'sql-injection',
            message: 'SQL text appears to be dynamically interpolated at a query sink; use bound parameters instead.',
            fixable: false,
          });
        } else if (
          !isSql && interpolated &&
          /(?:child_process\.)?(?:exec|execSync)$/i.test(exprText)
        ) {
          issues.push({
            id: `command-injection-${getLine(node.getStart(sourceFile))}`,
            severity: 'error',
            line: getLine(node.getStart(sourceFile)),
            rule: 'command-injection',
            message: 'A shell command is built from interpolated input; pass validated arguments without shell string interpolation.',
            fixable: false,
          });
        }
      }

      if (/\.sort$/i.test(exprText) && enclosingLoop(node)) {
        issues.push({
          id: `sort-in-loop-${getLine(node.getStart(sourceFile))}`,
          severity: 'warning',
          line: getLine(node.getStart(sourceFile)),
          rule: 'sort-in-loop',
          message: 'Sorting inside a loop repeats O(n log n) work; consider sorting once and reusing the result.',
          fixable: false,
        });
      }
      if (exprText === 'document.write') {
        issues.push({
          id: `document-write-${getLine(node.getStart(sourceFile))}`,
          severity: 'error',
          line: getLine(node.getStart(sourceFile)),
          rule: 'no-inner-html',
          message: '`document.write()` can inject markup into the page; use safe DOM APIs and sanitize untrusted input.',
          fixable: false,
        });
      }
      if (
        /(?:^|\.)createHash$/.test(exprText) &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0]) &&
        /^(?:md5|sha1)$/i.test(node.arguments[0].text)
      ) {
        issues.push({
          id: `weak-crypto-${getLine(node.getStart(sourceFile))}`,
          severity: 'warning',
          line: getLine(node.getStart(sourceFile)),
          rule: 'weak-crypto',
          message: `Weak cryptographic digest \`${node.arguments[0].text}\` detected; prefer \`sha256\` or \`sha512\`.`,
          fixable: false,
        });
      }
      if (exprText === 'Math.random') {
        let cur: ts.Node | undefined = node.parent;
        let isSecurityContext = false;
        while (cur) {
          if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) {
            if (/(?:token|secret|password|nonce|salt|apikey|otp|session|csrf)/i.test(cur.name.text)) {
              isSecurityContext = true;
              break;
            }
          } else if (ts.isFunctionDeclaration(cur) && cur.name) {
            if (/(?:token|secret|password|nonce|salt|apikey|otp|session|csrf)/i.test(cur.name.text)) {
              isSecurityContext = true;
              break;
            }
          }
          cur = cur.parent;
        }
        if (isSecurityContext) {
          issues.push({
            id: `insecure-random-${getLine(node.getStart(sourceFile))}`,
            severity: 'error',
            line: getLine(node.getStart(sourceFile)),
            rule: 'insecure-random',
            message: '`Math.random()` is not cryptographically secure; use `crypto.randomBytes()` or `crypto.randomUUID()` for tokens and secrets.',
            fixable: false,
          });
        }
      }
      if (
        /(?:^|\.)(?:readFile|readFileSync|writeFile|writeFileSync|unlink|unlinkSync|sendFile)$/.test(exprText) &&
        node.arguments[0]
      ) {
        const argText = node.arguments[0].getText(sourceFile);
        const isInterpolatedOrConcat =
          (ts.isTemplateExpression(node.arguments[0]) && node.arguments[0].templateSpans.length > 0) ||
          (ts.isBinaryExpression(node.arguments[0]) && node.arguments[0].operatorToken.kind === ts.SyntaxKind.PlusToken);
        if (isInterpolatedOrConcat && /(?:\breq\.|\bparams\.|\bquery\.|\.\.\/)/.test(argText)) {
          issues.push({
            id: `path-traversal-${getLine(node.getStart(sourceFile))}`,
            severity: 'error',
            line: getLine(node.getStart(sourceFile)),
            rule: 'path-traversal',
            message: 'Filesystem path is constructed from untrusted request input; normalize with `path.resolve` and verify it stays inside the base directory.',
            fixable: false,
          });
        }
      }
      if (
        exprText === 'JSON.parse' &&
        node.arguments[0] &&
        ts.isCallExpression(node.arguments[0]) &&
        node.arguments[0].expression.getText(sourceFile) === 'JSON.stringify' &&
        enclosingLoop(node)
      ) {
        issues.push({
          id: `json-clone-in-loop-${getLine(node.getStart(sourceFile))}`,
          severity: 'warning',
          line: getLine(node.getStart(sourceFile)),
          rule: 'json-clone-in-loop',
          message: '`JSON.parse(JSON.stringify(...))` inside a loop performs repeated serialization; hoist or clone only modified fields.',
          fixable: false,
        });
      }
    } else if (ts.isNewExpression(node) && node.expression.getText(sourceFile) === 'RegExp' && enclosingLoop(node)) {
      issues.push({
        id: `regex-in-loop-${getLine(node.getStart(sourceFile))}`,
        severity: 'warning',
        line: getLine(node.getStart(sourceFile)),
        rule: 'regex-in-loop',
        message: 'Compiling `new RegExp(...)` inside a loop repeats pattern compilation on every iteration; hoist it outside the loop.',
        fixable: false,
      });
    } else if (ts.isNewExpression(node) && node.expression.getText(sourceFile) === 'Function') {
      issues.push({
        id: `eval-constructor-${getLine(node.getStart(sourceFile))}`,
        severity: 'error',
        line: getLine(node.getStart(sourceFile)),
        rule: 'no-eval',
        message: 'The Function constructor evaluates dynamic code and can lead to code injection.',
        fixable: false,
      });
    } else if (ts.isPropertyAssignment(node) && node.name.getText(sourceFile) === 'dangerouslySetInnerHTML') {
      issues.push({
        id: `dangerous-html-${getLine(node.getStart(sourceFile))}`,
        severity: 'error',
        line: getLine(node.getStart(sourceFile)),
        rule: 'no-inner-html',
        message: '`dangerouslySetInnerHTML` bypasses React escaping; sanitize untrusted markup before rendering.',
        fixable: false,
      });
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
    if (hasHardcodedSecret(lineText)) {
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

/**
 * Blanks out Python comments and string literals so heuristic security rules do
 * not flag words like "pickle.loads" that only appear inside a string or comment.
 * Lengths and indentation are preserved so callers can keep line/column offsets.
 */
function stripPythonStringsAndComments(line: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
        out += ch;
        continue;
      }
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '#') break;
    out += ch;
  }
  return out;
}

function analyzePython(code: string): CodeAnalysis {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const symbols: SymbolInfo[] = [];
  const issues: DiagnosticIssue[] = [];
  const loopIndents: number[] = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const trimmed = line.trim();
    const indentation = line.match(/^\s*/)?.[0].replace(/\t/g, '    ').length ?? 0;
    if (trimmed) {
      while (loopIndents.length > 0 && loopIndents[loopIndents.length - 1] >= indentation) {
        loopIndents.pop();
      }
    }
    // Security heuristics run against the line with strings/comments blanked,
    // while symbol extraction below still uses the raw text.
    const scannable = stripPythonStringsAndComments(line);
    const loopMatch = line.match(/^(\s*)(?:async\s+)?(?:for|while)\b/);
    if (loopMatch) {
      if (loopIndents.length > 0) {
        issues.push({
          id: `py-nested-loop-${lineNum}`,
          severity: 'warning',
          line: lineNum,
          rule: 'nested-loop',
          message: 'Nested iteration may scale with the product of both input sizes; consider an indexed lookup or precomputation when inputs are large.',
          fixable: false,
        });
      }
      loopIndents.push(loopMatch[1].replace(/\t/g, '    ').length);
    }
    if (loopIndents.length > 0 && /\bawait\b/.test(scannable)) {
      issues.push({
        id: `py-await-in-loop-${lineNum}`,
        severity: 'warning',
        line: lineNum,
        rule: 'await-in-loop',
        message: 'Await inside a loop serializes iterations; if work is independent, consider bounded concurrency.',
        fixable: false,
      });
    }
    // SQL sinks are checked against the raw line: the dangerous pattern is an
    // f-string literal itself, so blanking strings would hide it.
    if (/\.execute\s*\(\s*f[\"'][^\"']*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^\"']*\{/i.test(line)) {
      issues.push({
        id: `py-sql-injection-${lineNum}`,
        severity: 'error',
        line: lineNum,
        rule: 'sql-injection',
        message: 'SQL is built with f-string interpolation at an execute sink; use bound query parameters.',
        fixable: false,
      });
    }
    if (/\byaml\.load\s*\(/.test(scannable) && !/SafeLoader|safe_load/.test(scannable)) {
      issues.push({
        id: `py-yaml-load-${lineNum}`,
        severity: 'error',
        line: lineNum,
        rule: 'unsafe-yaml-load',
        message: 'yaml.load() can construct unsafe objects from untrusted input; prefer yaml.safe_load().',
        fixable: false,
      });
    }
    if (/\bpickle\.(?:load|loads)\s*\(/.test(scannable)) {
      issues.push({
        id: `py-pickle-load-${lineNum}`,
        severity: 'error',
        line: lineNum,
        rule: 'unsafe-pickle-load',
        message: 'Unpickling untrusted data can execute code; use a data-only serialization format.',
        fixable: false,
      });
    }
    if (/\bos\.system\s*\(/.test(scannable) || /\bsubprocess\.(?:run|Popen|call|check_output)\s*\([^)]*shell\s*=\s*True/.test(scannable)) {
      issues.push({
        id: `py-command-injection-${lineNum}`,
        severity: 'warning',
        line: lineNum,
        rule: 'command-injection',
        message: 'Shell execution can turn interpolated input into commands; validate inputs and prefer argument arrays with shell=False.',
        fixable: false,
      });
    }
    if (hasHardcodedSecret(line)) {
      issues.push({
        id: `py-secret-${lineNum}`,
        severity: 'error',
        line: lineNum,
        rule: 'no-hardcoded-secrets',
        message: 'Potential hardcoded credential/API key detected; rotate it and move secrets to a managed environment.',
        fixable: false,
      });
    }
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
    if (/==\s*None\b|!=\s*None\b/.test(scannable)) {
      issues.push({
        id: `py-none-${lineNum}`,
        severity: 'warning',
        line: lineNum,
        rule: 'is-none',
        message: 'Use `is None` / `is not None` instead of `== None` / `!= None`.',
        fixable: true,
      });
    }
    if (/\beval\s*\(|\bexec\s*\(/.test(scannable)) {
      issues.push({
        id: `py-eval-${lineNum}`,
        severity: 'error',
        line: lineNum,
        rule: 'no-eval-exec',
        message: 'Dynamic `eval()`/`exec()` execution poses code injection risk.',
        fixable: false,
      });
    }
    if (/except\s*:/.test(scannable)) {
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

function analyzeSql(code: string): CodeAnalysis {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const issues: DiagnosticIssue[] = [];
  lines.forEach((line, index) => {
    if (/\bselect\s+\*\s+from\b/i.test(line)) {
      issues.push({
        id: `sql-select-star-${index + 1}`,
        severity: 'warning',
        line: index + 1,
        rule: 'select-star',
        message: '`SELECT *` reads every column and can increase I/O or break callers when schemas change; select the fields you need.',
        fixable: false,
      });
    }
  });
  return {
    language: 'sql',
    lines: lines.length,
    symbols: [],
    totalComplexity: 1,
    maintainabilityGrade: issues.length > 0 ? 'B' : 'A',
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
  if (norm === 'sql') {
    return analyzeSql(code);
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
