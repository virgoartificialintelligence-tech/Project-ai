import ts from 'typescript';

export interface AstTransformResult {
  code: string;
  changes: string[];
}

export function astAutoFix(code: string): AstTransformResult {
  const changes: string[] = [];
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);

  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const factory = context.factory;
    const visit: ts.Visitor = (node) => {
      // var -> let
      if (ts.isVariableDeclarationList(node) && (node.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
        changes.push('Replaced `var` with block-scoped `let`');
        const visited = ts.visitEachChild(node, visit, context);
        return factory.createVariableDeclarationList(visited.declarations, ts.NodeFlags.Let);
      }

      // == / != -> === / !==
      if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind;
        if (op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
          const isNullCheck =
            node.right.kind === ts.SyntaxKind.NullKeyword ||
            node.left.kind === ts.SyntaxKind.NullKeyword;
          if (!isNullCheck) {
            const nextOp =
              op === ts.SyntaxKind.EqualsEqualsToken
                ? ts.SyntaxKind.EqualsEqualsEqualsToken
                : ts.SyntaxKind.ExclamationEqualsEqualsToken;
            changes.push(
              op === ts.SyntaxKind.EqualsEqualsToken
                ? 'Replaced loose `==` with strict `===`'
                : 'Replaced loose `!=` with strict `!==`'
            );
            const left = ts.visitNode(node.left, visit) as ts.Expression;
            const right = ts.visitNode(node.right, visit) as ts.Expression;
            return factory.createBinaryExpression(left, factory.createToken(nextOp), right);
          }
        }

        // `i <= arr.length` is an off-by-one. `i <= arr.length - 1` (and any other
        // expression ending in `.length`) is legitimate and must not be rewritten.
        if (
          op === ts.SyntaxKind.LessThanEqualsToken &&
          ts.isPropertyAccessExpression(node.right) &&
          node.right.name.text === 'length'
        ) {
          changes.push('Fixed off-by-one `<= .length` to `< .length`');
          const left = ts.visitNode(node.left, visit) as ts.Expression;
          const right = ts.visitNode(node.right, visit) as ts.Expression;
          return factory.createBinaryExpression(
            left,
            factory.createToken(ts.SyntaxKind.LessThanToken),
            right
          );
        }

        // elem.innerHTML = x -> elem.textContent = x
        if (
          op === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(node.left) &&
          node.left.name.text === 'innerHTML'
        ) {
          changes.push('Replaced unsafe `.innerHTML` assignment with `.textContent`');
          const safeLeft = factory.createPropertyAccessExpression(node.left.expression, 'textContent');
          const right = ts.visitNode(node.right, visit) as ts.Expression;
          return factory.createBinaryExpression(
            safeLeft,
            factory.createToken(ts.SyntaxKind.EqualsToken),
            right
          );
        }
      }

      return ts.visitEachChild(node, visit, context);
    };

    return (sf) => ts.visitNode(sf, visit) as ts.SourceFile;
  };

  const result = ts.transform(sourceFile, [transformer]);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  let output = printer.printFile(result.transformed[0]);
  result.dispose();

  // Fix unawaited fetch calls if any. The replacer is anchored to assignment
  // position and skips `await fetch(` so it never produces `await await`.
  if (/=\s*fetch\s*\(/.test(output) && !/await\s+fetch\s*\(/.test(output)) {
    output = output.replace(/(=\s*)(?<!await\s+)fetch(\s*\()/g, '$1await fetch$2');
    changes.push('Added missing `await` on `fetch()`');
  }

  return { code: output.trimEnd(), changes: [...new Set(changes)] };
}

export function astAddErrorHandling(code: string): AstTransformResult {
  const changes: string[] = [];
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const f = ts.factory;

  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const wrapBlock = (block: ts.Block, fnName: string): ts.Block => {
      if (block.statements.length === 1 && ts.isTryStatement(block.statements[0])) {
        return block;
      }
      changes.push(`Wrapped \`${fnName}\` body in try/catch boundary`);
      const errParam = f.createVariableDeclaration(f.createIdentifier('error'));
      const catchClause = f.createCatchClause(
        errParam,
        f.createBlock(
          [
            f.createThrowStatement(
              f.createNewExpression(f.createIdentifier('Error'), undefined, [
                f.createTemplateExpression(f.createTemplateHead(`${fnName} failed: `), [
                  f.createTemplateSpan(
                    f.createConditionalExpression(
                      f.createBinaryExpression(
                        f.createIdentifier('error'),
                        f.createToken(ts.SyntaxKind.InstanceOfKeyword),
                        f.createIdentifier('Error')
                      ),
                      f.createToken(ts.SyntaxKind.QuestionToken),
                      f.createPropertyAccessExpression(f.createIdentifier('error'), 'message'),
                      f.createToken(ts.SyntaxKind.ColonToken),
                      f.createCallExpression(f.createIdentifier('String'), undefined, [
                        f.createIdentifier('error'),
                      ])
                    ),
                    f.createTemplateTail('')
                  ),
                ]),
              ])
            ),
          ],
          true
        )
      );
      return f.createBlock([f.createTryStatement(block, catchClause, undefined)], true);
    };

    const visit: ts.Visitor = (node) => {
      if (ts.isFunctionDeclaration(node) && node.body) {
        const name = node.name?.text ?? 'anonymous';
        return f.updateFunctionDeclaration(
          node,
          node.modifiers,
          node.asteriskToken,
          node.name,
          node.typeParameters,
          node.parameters,
          node.type,
          wrapBlock(node.body, name)
        );
      }
      if (ts.isMethodDeclaration(node) && node.body) {
        const name = node.name.getText(sourceFile);
        return f.updateMethodDeclaration(
          node,
          node.modifiers,
          node.asteriskToken,
          node.name,
          node.questionToken,
          node.typeParameters,
          node.parameters,
          node.type,
          wrapBlock(node.body, name)
        );
      }
      return ts.visitEachChild(node, visit, context);
    };

    return (sf) => ts.visitNode(sf, visit) as ts.SourceFile;
  };

  const result = ts.transform(sourceFile, [transformer]);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const output = printer.printFile(result.transformed[0]);
  result.dispose();

  return { code: output.trimEnd(), changes };
}

export function astMakeAsync(code: string): AstTransformResult {
  const changes: string[] = [];
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const f = ts.factory;

  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visit: ts.Visitor = (node) => {
      if (ts.isFunctionDeclaration(node) && node.body) {
        const hasAsync = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
        if (!hasAsync) {
          changes.push(`Converted \`${node.name?.text ?? 'function'}\` to async`);
          const nextMods = [...(node.modifiers ?? []), f.createModifier(ts.SyntaxKind.AsyncKeyword)];
          const nextType =
            node.type && !node.type.getText(sourceFile).startsWith('Promise<')
              ? f.createTypeReferenceNode('Promise', [node.type])
              : node.type;
          return f.updateFunctionDeclaration(
            node,
            nextMods,
            node.asteriskToken,
            node.name,
            node.typeParameters,
            node.parameters,
            nextType,
            node.body
          );
        }
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (sf) => ts.visitNode(sf, visit) as ts.SourceFile;
  };

  const result = ts.transform(sourceFile, [transformer]);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const output = printer.printFile(result.transformed[0]);
  result.dispose();

  return { code: output.trimEnd(), changes };
}

export function astAddMemoization(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const fnNames: string[] = [];

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      fnNames.push(node.name.text);
    }
  });

  const target = fnNames[0];
  if (!target) {
    return { code, changes: [] };
  }

  const memoWrapper = [
    '',
    `export function memoize<TArgs extends unknown[], TResult>(fn: (...args: TArgs) => TResult) {`,
    `  const cache = new Map<string, TResult>();`,
    `  return (...args: TArgs): TResult => {`,
    `    const key = JSON.stringify(args);`,
    `    if (cache.has(key)) return cache.get(key)!;`,
    `    const val = fn(...args);`,
    `    cache.set(key, val);`,
    `    return val;`,
    `  };`,
    `}`,
    '',
    `export const memoized_${target} = memoize(${target});`,
  ].join('\n');

  return {
    code: `${code.trimEnd()}\n${memoWrapper}`,
    changes: [`Added generic Map memoization wrapper \`memoized_${target}\``],
  };
}

export function astConvertJsTsToPython(code: string): AstTransformResult {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let indentLevel = 0;

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line || line === '{') continue;
    if (line.startsWith('}')) {
      indentLevel = Math.max(0, indentLevel - 1);
      if (line.includes('else')) {
        out.push(`${'    '.repeat(indentLevel)}else:`);
        indentLevel++;
      }
      continue;
    }

    // Comments
    if (line.startsWith('//')) {
      out.push(`${'    '.repeat(indentLevel)}# ${line.slice(2).trim()}`);
      continue;
    }

    // Remove trailing semicolons & braces
    const opensBlock = line.endsWith('{');
    line = line.replace(/\{$/, '').replace(/;$/, '').trim();

    // Skip TS interfaces/types
    if (/^(export\s+)?(interface|type)\s+/.test(line)) {
      if (opensBlock) indentLevel++;
      continue;
    }

    line = line.replace(/^export\s+(default\s+)?/, '');
    line = line.replace(/^(const|let|var)\s+/, '');
    line = line.replace(/\bconsole\.log\s*\(/g, 'print(');
    line = line.replace(/\b===\b|==/g, '==');
    line = line.replace(/\b!==\b|!=/g, '!=');
    line = line.replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b|\bundefined\b/g, 'None');
    line = line.replace(/&&/g, ' and ').replace(/\|\|/g, ' or ');
    line = line.replace(/Math\.floor\(([^)]+)\)/g, 'int($1)');

    // Function declaration
    const fnMatch = line.match(/^(?:async\s+)?function\s+([a-zA-Z_$][\w$]*)(?:<[^>]+>)?\s*\(([^)]*)\)(?:\s*:\s*[^)]+)?$/);
    if (fnMatch) {
      const cleanParams = fnMatch[2]
        .split(',')
        .map((p) => p.trim().split(':')[0].trim())
        .filter(Boolean)
        .join(', ');
      out.push(`${'    '.repeat(indentLevel)}def ${fnMatch[1]}(${cleanParams}):`);
      if (opensBlock) indentLevel++;
      continue;
    }

    // If / Elif / While
    const ifMatch = line.match(/^if\s*\((.+)\)$/);
    if (ifMatch) {
      out.push(`${'    '.repeat(indentLevel)}if ${ifMatch[1]}:`);
      if (opensBlock) indentLevel++;
      continue;
    }
    const whileMatch = line.match(/^while\s*\((.+)\)$/);
    if (whileMatch) {
      out.push(`${'    '.repeat(indentLevel)}while ${whileMatch[1]}:`);
      if (opensBlock) indentLevel++;
      continue;
    }

    out.push(`${'    '.repeat(indentLevel)}${line}${opensBlock ? ':' : ''}`);
    if (opensBlock) indentLevel++;
  }

  return {
    code: out.join('\n'),
    changes: ['Transpiled JS/TS syntax to Python'],
  };
}

export function astAddInputValidation(code: string): AstTransformResult {
  const changes: string[] = [];
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const f = ts.factory;

  const buildGuardForParam = (param: ts.ParameterDeclaration): ts.Statement | null => {
    if (!ts.isIdentifier(param.name) || param.questionToken || param.initializer || param.dotDotDotToken) {
      return null;
    }
    const name = param.name.text;
    const typeText = param.type ? param.type.getText(sourceFile).trim().toLowerCase() : '';

    const throwTypeError = (msg: string) =>
      f.createThrowStatement(
        f.createNewExpression(f.createIdentifier('TypeError'), undefined, [f.createStringLiteral(msg)])
      );

    if (typeText === 'string') {
      return f.createIfStatement(
        f.createBinaryExpression(
          f.createTypeOfExpression(f.createIdentifier(name)),
          f.createToken(ts.SyntaxKind.ExclamationEqualsEqualsToken),
          f.createStringLiteral('string')
        ),
        throwTypeError(`Expected parameter '${name}' to be a string`)
      );
    }

    if (typeText === 'number') {
      return f.createIfStatement(
        f.createBinaryExpression(
          f.createBinaryExpression(
            f.createTypeOfExpression(f.createIdentifier(name)),
            f.createToken(ts.SyntaxKind.ExclamationEqualsEqualsToken),
            f.createStringLiteral('number')
          ),
          f.createToken(ts.SyntaxKind.BarBarToken),
          f.createPrefixUnaryExpression(
            ts.SyntaxKind.ExclamationToken,
            f.createCallExpression(
              f.createPropertyAccessExpression(f.createIdentifier('Number'), 'isFinite'),
              undefined,
              [f.createIdentifier(name)]
            )
          )
        ),
        throwTypeError(`Expected parameter '${name}' to be a finite number`)
      );
    }

    if (typeText === 'boolean') {
      return f.createIfStatement(
        f.createBinaryExpression(
          f.createTypeOfExpression(f.createIdentifier(name)),
          f.createToken(ts.SyntaxKind.ExclamationEqualsEqualsToken),
          f.createStringLiteral('boolean')
        ),
        throwTypeError(`Expected parameter '${name}' to be a boolean`)
      );
    }

    if (typeText.endsWith('[]') || typeText.startsWith('array<') || typeText.startsWith('readonly ')) {
      return f.createIfStatement(
        f.createPrefixUnaryExpression(
          ts.SyntaxKind.ExclamationToken,
          f.createCallExpression(
            f.createPropertyAccessExpression(f.createIdentifier('Array'), 'isArray'),
            undefined,
            [f.createIdentifier(name)]
          )
        ),
        throwTypeError(`Expected parameter '${name}' to be an array`)
      );
    }

    return f.createIfStatement(
      f.createBinaryExpression(
        f.createBinaryExpression(
          f.createIdentifier(name),
          f.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
          f.createIdentifier('undefined')
        ),
        f.createToken(ts.SyntaxKind.BarBarToken),
        f.createBinaryExpression(
          f.createIdentifier(name),
          f.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
          f.createNull()
        )
      ),
      throwTypeError(`Parameter '${name}' is required`)
    );
  };

  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visit: ts.Visitor = (node) => {
      if (ts.isFunctionDeclaration(node) && node.body && node.parameters.length > 0) {
        const fnName = node.name?.text ?? 'anonymous';
        const firstStmtText = node.body.statements[0]?.getText(sourceFile) ?? '';
        if (firstStmtText.includes('TypeError(')) {
          return node;
        }
        const guards = node.parameters
          .map(buildGuardForParam)
          .filter((stmt): stmt is ts.Statement => stmt !== null);
        if (guards.length > 0) {
          changes.push(`Added ${guards.length} runtime parameter guard(s) to \`${fnName}\``);
          return f.updateFunctionDeclaration(
            node,
            node.modifiers,
            node.asteriskToken,
            node.name,
            node.typeParameters,
            node.parameters,
            node.type,
            f.createBlock([...guards, ...node.body.statements], true)
          );
        }
      }
      return ts.visitEachChild(node, visit, context);
    };

    return (sf) => ts.visitNode(sf, visit) as ts.SourceFile;
  };

  const result = ts.transform(sourceFile, [transformer]);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const output = printer.printFile(result.transformed[0]);
  result.dispose();

  return { code: output.trimEnd(), changes };
}

export function astAddRetryWithBackoff(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const fnNames: string[] = [];

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      fnNames.push(node.name.text);
    }
  });

  const target = fnNames[0];
  if (!target) {
    return { code, changes: [] };
  }

  const retryWrapper = [
    '',
    'export interface RetryOptions {',
    '  maxAttempts?: number;',
    '  baseDelayMs?: number;',
    '  maxDelayMs?: number;',
    '}',
    '',
    'export async function withRetry<T>(',
    '  operation: () => Promise<T> | T,',
    '  options: RetryOptions = {}',
    '): Promise<T> {',
    '  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);',
    '  const baseDelayMs = Math.max(10, options.baseDelayMs ?? 100);',
    '  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2000);',
    '  let lastError: unknown;',
    '  for (let attempt = 1; attempt <= maxAttempts; attempt++) {',
    '    try {',
    '      return await operation();',
    '    } catch (error) {',
    '      lastError = error;',
    '      if (attempt === maxAttempts) break;',
    '      const delay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));',
    '      await new Promise((resolve) => setTimeout(resolve, delay));',
    '    }',
    '  }',
    '  throw lastError instanceof Error ? lastError : new Error(String(lastError));',
    '}',
    '',
    `export const retried_${target} = (...args: Parameters<typeof ${target}>, options?: RetryOptions) =>`,
    `  withRetry(() => ${target}(...args), options);`,
  ].join('\n');

  return {
    code: `${code.trimEnd()}\n${retryWrapper}`,
    changes: [`Added exponential backoff retry wrapper \`retried_${target}\``],
  };
}

export function astAddTimingInstrumentation(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const fnNames: string[] = [];

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      fnNames.push(node.name.text);
    }
  });

  const target = fnNames[0];
  if (!target) {
    return { code, changes: [] };
  }

  const timingWrapper = [
    '',
    'export interface TimingReport<T> {',
    '  result: T;',
    '  durationMs: number;',
    '  fnName: string;',
    '}',
    '',
    'export function withTiming<TArgs extends unknown[], TResult>(',
    '  fnName: string,',
    '  fn: (...args: TArgs) => TResult',
    ') {',
    '  return (...args: TArgs): TimingReport<TResult> => {',
    '    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();',
    '    const result = fn(...args);',
    '    const endedAt = typeof performance !== "undefined" ? performance.now() : Date.now();',
    '    const durationMs = Number((endedAt - startedAt).toFixed(3));',
    '    console.log(`[timing] ${fnName} completed in ${durationMs}ms`);',
    '    return { result, durationMs, fnName };',
    '  };',
    '}',
    '',
    `export const timed_${target} = withTiming(${JSON.stringify(target)}, ${target});`,
  ].join('\n');

  return {
    code: `${code.trimEnd()}\n${timingWrapper}`,
    changes: [`Added execution timing profiler \`timed_${target}\``],
  };
}

function mapPythonTypeToTs(pyType: string): string {
  const raw = pyType.trim();
  if (!raw) return 'unknown';
  const optionalMatch = raw.match(/^Optional\[(.+)\]$/);
  if (optionalMatch) return `${mapPythonTypeToTs(optionalMatch[1])} | null`;
  const listMatch = raw.match(/^(?:list|List|Sequence|Iterable)\[(.+)\]$/);
  if (listMatch) return `${mapPythonTypeToTs(listMatch[1])}[]`;
  const dictMatch = raw.match(/^(?:dict|Dict|Mapping)\[([^,]+),\s*(.+)\]$/);
  if (dictMatch) return `Record<${mapPythonTypeToTs(dictMatch[1])}, ${mapPythonTypeToTs(dictMatch[2])}>`;
  const lower = raw.toLowerCase();
  if (lower === 'int' || lower === 'float') return 'number';
  if (lower === 'str') return 'string';
  if (lower === 'bool') return 'boolean';
  if (lower === 'none') return 'void';
  if (lower === 'any' || lower === 'object') return 'unknown';
  return raw;
}

export function astConvertPythonToTypeScript(code: string): AstTransformResult {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const indentStack: number[] = [0];

  const closeIndentsTo = (targetIndent: number) => {
    while (indentStack.length > 1 && indentStack[indentStack.length - 1] > targetIndent) {
      indentStack.pop();
      const pad = '  '.repeat(indentStack.length - 1);
      out.push(`${pad}}`);
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Skip Python-only imports and __main__ guard
    if (/^(?:from\s+\S+\s+import\s+|import\s+(?:typing|dataclasses|re|math|collections|heapq)\b)/.test(trimmed)) {
      continue;
    }
    if (/^if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(trimmed)) {
      continue;
    }

    const rawIndent = (rawLine.match(/^\s*/)?.[0] ?? '').replace(/\t/g, '    ').length;

    if (/^(?:elif\b|else\s*:)/.test(trimmed)) {
      while (indentStack.length > 1 && indentStack[indentStack.length - 1] > rawIndent) {
        indentStack.pop();
      }
      if (indentStack.length > 1 && indentStack[indentStack.length - 1] > rawIndent) {
        indentStack.pop();
      }
    } else {
      closeIndentsTo(rawIndent);
    }

    const pad = '  '.repeat(Math.max(0, indentStack.length - 1));

    if (trimmed.startsWith('#')) {
      out.push(`${pad}// ${trimmed.slice(1).trim()}`);
      continue;
    }

    let expr = trimmed
      .replace(/\bNone\b/g, 'null')
      .replace(/\bTrue\b/g, 'true')
      .replace(/\bFalse\b/g, 'false')
      .replace(/\bis\s+not\s+null\b/g, '!== null')
      .replace(/\bis\s+null\b/g, '=== null')
      .replace(/\band\b/g, '&&')
      .replace(/\bor\b/g, '||')
      .replace(/\bprint\s*\(/g, 'console.log(');

    // Convert Python f-strings f"hello {x}" -> `hello ${x}`
    expr = expr.replace(/\bf(["'])(.*?)\1/g, (_m, _q, inner: string) => {
      return `\`${inner.replace(/\{([^}]+)\}/g, '${$1}')}\``;
    });

    const defMatch = trimmed.match(/^(async\s+)?def\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?\s*:$/);
    if (defMatch) {
      const asyncPrefix = defMatch[1] ? 'async ' : '';
      const fnName = defMatch[2];
      const rawParams = defMatch[3]
        .split(',')
        .map((p) => p.trim())
        .filter((p) => p && p !== 'self' && p !== 'cls');
      const tsParams = rawParams
        .map((p) => {
          const [lhs, defaultVal] = p.split('=').map((s) => s.trim());
          const [pName, pType] = lhs.split(':').map((s) => s.trim());
          const mappedType = pType ? `: ${mapPythonTypeToTs(pType)}` : ': unknown';
          const mappedDefault = defaultVal
            ? ` = ${defaultVal.replace(/\bNone\b/g, 'null').replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false')}`
            : '';
          return `${pName}${mappedType}${mappedDefault}`;
        })
        .join(', ');
      const retType = defMatch[4] ? mapPythonTypeToTs(defMatch[4]) : 'unknown';
      const finalRet = asyncPrefix && !retType.startsWith('Promise<') ? `Promise<${retType}>` : retType;
      out.push(`${pad}export ${asyncPrefix}function ${fnName}(${tsParams}): ${finalRet} {`);
      indentStack.push(rawIndent + 4);
      continue;
    }

    const ifMatch = expr.match(/^if\s+(.+):$/);
    if (ifMatch) {
      out.push(`${pad}if (${ifMatch[1]}) {`);
      indentStack.push(rawIndent + 4);
      continue;
    }

    const elifMatch = expr.match(/^elif\s+(.+):$/);
    if (elifMatch) {
      const prevPad = '  '.repeat(Math.max(0, indentStack.length - 2));
      out.push(`${prevPad}} else if (${elifMatch[1]}) {`);
      continue;
    }

    if (/^else\s*:$/.test(expr)) {
      const prevPad = '  '.repeat(Math.max(0, indentStack.length - 2));
      out.push(`${prevPad}} else {`);
      continue;
    }

    const forMatch = expr.match(/^for\s+([a-zA-Z_]\w*)\s+in\s+(.+):$/);
    if (forMatch) {
      out.push(`${pad}for (const ${forMatch[1]} of ${forMatch[2]}) {`);
      indentStack.push(rawIndent + 4);
      continue;
    }

    const whileMatch = expr.match(/^while\s+(.+):$/);
    if (whileMatch) {
      out.push(`${pad}while (${whileMatch[1]}) {`);
      indentStack.push(rawIndent + 4);
      continue;
    }

    const raiseMatch = expr.match(/^raise\s+\w+\((.*)\)$/);
    if (raiseMatch) {
      out.push(`${pad}throw new Error(${raiseMatch[1]});`);
      continue;
    }

    const assignMatch = expr.match(/^([a-zA-Z_]\w*)(?:\s*:\s*([^=]+))?\s*=\s*(.+)$/);
    if (assignMatch && !expr.startsWith('return ')) {
      const varName = assignMatch[1];
      const varType = assignMatch[2] ? `: ${mapPythonTypeToTs(assignMatch[2])}` : '';
      const rhs = assignMatch[3];
      out.push(`${pad}const ${varName}${varType} = ${rhs};`);
      continue;
    }

    out.push(`${pad}${expr.replace(/;$/, '')};`);
  }

  closeIndentsTo(0);

  return {
    code: out.join('\n'),
    changes: ['Transpiled Python syntax and type hints to TypeScript'],
  };
}

export function astAddJSDocComments(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const insertions: Array<{ lineIndex: number; block: string[]; name: string }> = [];

  const getLineIndex = (pos: number): number => sourceFile.getLineAndCharacterOfPosition(pos).line;

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const startLine = getLineIndex(node.getStart(sourceFile));
      const prevLine = startLine > 0 ? lines[startLine - 1]?.trim() ?? '' : '';
      if (prevLine.endsWith('*/')) return;

      const fnName = node.name.text;
      const isAsync = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
      const retType = node.type ? node.type.getText(sourceFile) : isAsync ? 'Promise<unknown>' : 'unknown';

      const docLines: string[] = [
        '/**',
        ` * Executes \`${fnName}\`${isAsync ? ' asynchronously' : ''}.`,
      ];
      for (const param of node.parameters) {
        const paramName = param.name.getText(sourceFile);
        const paramType = param.type ? param.type.getText(sourceFile) : 'unknown';
        docLines.push(` * @param {${paramType}} ${paramName} - Input parameter \`${paramName}\`.`);
      }
      docLines.push(` * @returns {${retType}} Computed result.`);
      docLines.push(' */');

      insertions.push({ lineIndex: startLine, block: docLines, name: fnName });
    } else if (ts.isClassDeclaration(node) && node.name) {
      const startLine = getLineIndex(node.getStart(sourceFile));
      const prevLine = startLine > 0 ? lines[startLine - 1]?.trim() ?? '' : '';
      if (prevLine.endsWith('*/')) return;

      const className = node.name.text;
      const docLines = [
        '/**',
        ` * \`${className}\` domain class.`,
        ' */',
      ];
      insertions.push({ lineIndex: startLine, block: docLines, name: className });
    }
  });

  if (insertions.length === 0) {
    return { code, changes: [] };
  }

  const outLines = [...lines];
  for (let i = insertions.length - 1; i >= 0; i--) {
    const ins = insertions[i];
    outLines.splice(ins.lineIndex, 0, ...ins.block);
  }

  return {
    code: outLines.join('\n'),
    changes: insertions.map((ins) => `Generated structured JSDoc annotation for \`${ins.name}\``),
  };
}

export function astAddTimeoutGuard(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const fnNames: string[] = [];

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      fnNames.push(node.name.text);
    }
  });

  const target = fnNames[0];
  if (!target) {
    return { code, changes: [] };
  }

  const timeoutWrapper = [
    '',
    'export class TimeoutError extends Error {',
    '  readonly timeoutMs: number;',
    '  constructor(operationName: string, timeoutMs: number) {',
    '    super(`Operation "${operationName}" timed out after ${timeoutMs}ms`);',
    "    this.name = 'TimeoutError';",
    '    this.timeoutMs = timeoutMs;',
    '  }',
    '}',
    '',
    'export async function withTimeout<T>(',
    '  operation: () => Promise<T> | T,',
    '  timeoutMs = 5000,',
    "  operationName = 'operation'",
    '): Promise<T> {',
    '  let timer: ReturnType<typeof setTimeout> | undefined;',
    '  const timeoutPromise = new Promise<never>((_resolve, reject) => {',
    '    timer = setTimeout(() => reject(new TimeoutError(operationName, timeoutMs)), timeoutMs);',
    '  });',
    '  try {',
    '    return await Promise.race([Promise.resolve(operation()), timeoutPromise]);',
    '  } finally {',
    '    if (timer !== undefined) clearTimeout(timer);',
    '  }',
    '}',
    '',
    `export const withDeadline_${target} = (timeoutMs = 5000, ...args: Parameters<typeof ${target}>) =>`,
    `  withTimeout(() => ${target}(...args), timeoutMs, ${JSON.stringify(target)});`,
  ].join('\n');

  return {
    code: `${code.trimEnd()}\n${timeoutWrapper}`,
    changes: [`Added deadline timeout wrapper \`withDeadline_${target}\``],
  };
}

export function astExtractInterface(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const interfaces: string[] = [];
  const changes: string[] = [];

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const className = node.name.text;
      const interfaceName = `I${className}`;
      const members: string[] = [];

      for (const member of node.members) {
        const mods = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
        const isPrivateOrProtected = mods?.some(
          (m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword
        );
        const isStatic = mods?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
        if (isPrivateOrProtected || isStatic) continue;

        if (ts.isPropertyDeclaration(member) && member.name) {
          const propName = member.name.getText(sourceFile);
          if (propName.startsWith('#')) continue;
          const propType = member.type ? member.type.getText(sourceFile) : 'unknown';
          const readonlyMod = mods?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
            ? 'readonly '
            : '';
          const optToken = member.questionToken ? '?' : '';
          members.push(`  ${readonlyMod}${propName}${optToken}: ${propType};`);
        } else if (ts.isMethodDeclaration(member) && member.name) {
          const methodName = member.name.getText(sourceFile);
          if (methodName.startsWith('#')) continue;
          const isAsync = mods?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
          const params = member.parameters
            .map((p) => {
              const pName = p.name.getText(sourceFile);
              const pOpt = p.questionToken || p.initializer ? '?' : '';
              const pType = p.type ? p.type.getText(sourceFile) : 'unknown';
              return `${pName}${pOpt}: ${pType}`;
            })
            .join(', ');
          const rawRet = member.type ? member.type.getText(sourceFile) : isAsync ? 'Promise<unknown>' : 'unknown';
          members.push(`  ${methodName}(${params}): ${rawRet};`);
        }
      }

      interfaces.push(['export interface ' + interfaceName + ' {', ...members, '}'].join('\n'));
      changes.push(`Extracted contract \`${interfaceName}\` from class \`${className}\``);
    }
  });

  if (interfaces.length === 0) {
    return { code, changes: [] };
  }

  return {
    code: `${interfaces.join('\n\n')}\n\n${code.trimStart()}`,
    changes,
  };
}

export function astConvertCallbacksToAsync(code: string): AstTransformResult {
  const sourceFile = ts.createSourceFile('input.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const fnNames: string[] = [];

  ts.forEachChild(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      fnNames.push(node.name.text);
    }
  });

  const target = fnNames[0];
  if (!target) {
    return { code, changes: [] };
  }

  const promisifiedHelper = [
    '',
    'export type NodeCallback<TResult> = (error: Error | null | undefined, result?: TResult) => void;',
    '',
    'export function promisifyCallback<TArgs extends unknown[], TResult>(',
    '  fn: (...args: [...TArgs, NodeCallback<TResult>]) => void',
    ') {',
    '  return (...args: TArgs): Promise<TResult> =>',
    '    new Promise<TResult>((resolve, reject) => {',
    '      fn(...args, (err, result) => {',
    '        if (err) reject(err);',
    '        else resolve(result as TResult);',
    '      });',
    '    });',
    '}',
    '',
    `export const promisified_${target} = promisifyCallback(${target} as any);`,
  ].join('\n');

  return {
    code: `${code.trimEnd()}\n${promisifiedHelper}`,
    changes: [`Added Promise-based wrapper \`promisified_${target}\` for callback-style function \`${target}\``],
  };
}

export function astFreezeImmutability(code: string): AstTransformResult {
  const helper = [
    'export type DeepReadonly<T> = T extends (...args: any[]) => any',
    '  ? T',
    '  : T extends ReadonlyArray<infer U>',
    '    ? ReadonlyArray<DeepReadonly<U>>',
    '    : T extends object',
    '      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }',
    '      : T;',
    '',
    'export function deepFreeze<T>(value: T): DeepReadonly<T> {',
    "  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {",
    '    return value as DeepReadonly<T>;',
    '  }',
    '  Object.freeze(value);',
    '  for (const key of Reflect.ownKeys(value)) {',
    '    const prop = (value as Record<PropertyKey, unknown>)[key];',
    "    if (prop !== null && (typeof prop === 'object' || typeof prop === 'function') && !Object.isFrozen(prop)) {",
    '      deepFreeze(prop);',
    '    }',
    '  }',
    '  return value as DeepReadonly<T>;',
    '}',
  ].join('\n');

  return {
    code: `${code.trimEnd()}\n\n${helper}`,
    changes: ['Added recursive `deepFreeze<T>` and `DeepReadonly<T>` runtime immutability helper'],
  };
}
