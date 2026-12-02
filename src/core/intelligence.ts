import {
  astAddErrorHandling,
  astAddInputValidation,
  astAddJSDocComments,
  astAddMemoization,
  astAddRetryWithBackoff,
  astAddTimeoutGuard,
  astAddTimingInstrumentation,
  astAutoFix,
  astConvertCallbacksToAsync,
  astConvertJsTsToPython,
  astConvertPythonToTypeScript,
  astExtractInterface,
  astFreezeImmutability,
  astMakeAsync,
} from './astTransformer.js';
import type { StrictnessMode, TaskMode } from './types.js';

export interface IntelligenceOutcome {
  rawOutput: string;
  intent: string;
  steps: string[];
}

function toPascalCase(word: string): string {
  const clean = word.replace(/[^a-zA-Z0-9]/g, '');
  if (!clean) return 'Entity';
  return clean[0].toUpperCase() + clean.slice(1);
}

function singularize(word: string): string {
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function tryFollowUpIntelligence(params: {
  prompt: string;
  mode: TaskMode;
  strictness: StrictnessMode;
  language: string;
  activeCode: string;
}): IntelligenceOutcome | null {
  const { prompt, mode, strictness, language, activeCode } = params;
  const p = prompt.toLowerCase();
  const isJsTs = ['typescript', 'ts', 'tsx', 'javascript', 'js', 'jsx'].includes(language);
  const isPython = ['python', 'py'].includes(language) || /\bdef\s+\w+\s*\([^)]*\)\s*(?:->[^:]+)?\s*:/m.test(activeCode);

  if (/\bconvert\s+(to|into)\s+python\b/.test(p) && isJsTs && !/\bdef\s+\w+\s*\(/.test(activeCode)) {
    const res = astConvertJsTsToPython(activeCode);
    return {
      rawOutput: `\`\`\`python\n# file: main.py\n${res.code}\n\`\`\``,
      intent: 'cross_language_transpile',
      steps: ['AST Intent: convert JS/TS -> Python', ...res.changes],
    };
  }

  if (/\bconvert\s+(to|into)\s+(typescript|ts|javascript|js)\b/.test(p) && isPython) {
    const res = astConvertPythonToTypeScript(activeCode);
    return {
      rawOutput: `\`\`\`typescript\n// file: main.ts\n${res.code}\n\`\`\``,
      intent: 'cross_language_transpile_py_to_ts',
      steps: ['AST Intent: convert Python -> TypeScript', ...res.changes],
    };
  }

  if (
    isJsTs &&
    /\b(input\s+validation|validate\s+(?:inputs?|params?|parameters?|arguments?)|runtime\s+guards?|guard\s+clauses?|defensive\s+checks?)\b/.test(p)
  ) {
    const res = astAddInputValidation(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_input_validation',
        steps: ['AST Transform: runtime parameter guards', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(error\s+handling|try\s*\/?\s*catch|catch\s+errors)\b/.test(p)) {
    const res = astAddErrorHandling(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_error_boundary',
        steps: ['AST Transform: error boundaries', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(retry|exponential\s+backoff|backoff|with\s*retry)\b/.test(p)) {
    const res = astAddRetryWithBackoff(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_retry_backoff',
        steps: ['AST Transform: exponential backoff retry wrapper', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(timing|instrument\w*|benchmark|measure\s+(?:execution\s+)?time|execution\s+time|telemetry)\b/.test(p)) {
    const res = astAddTimingInstrumentation(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_timing_instrumentation',
        steps: ['AST Transform: execution timing profiler', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(jsdoc|docstrings?|document\s+functions?|add\s+documentation)\b/.test(p)) {
    const res = astAddJSDocComments(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_jsdoc_generation',
        steps: ['AST Transform: structured JSDoc generation', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(timeout|deadline|with\s*timeout|time\s*limit)\b/.test(p)) {
    const res = astAddTimeoutGuard(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_timeout_guard',
        steps: ['AST Transform: deadline timeout guard', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(extract\s+interface|generate\s+interface|interface\s+from\s+class)\b/.test(p)) {
    const res = astExtractInterface(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_extract_interface',
        steps: ['AST Transform: interface extraction from class AST', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(promisify|callback\s+to\s+(?:promise|async)|convert\s+callbacks?)\b/.test(p)) {
    const res = astConvertCallbacksToAsync(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_promisify_callbacks',
        steps: ['AST Transform: callback-to-Promise wrapper', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(deep\s*freeze|make\s+immutable|enforce\s+immutability|readonly\s+freeze)\b/.test(p)) {
    const res = astFreezeImmutability(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_freeze_immutability',
        steps: ['AST Transform: recursive deepFreeze immutability helper', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(make\s+it\s+async|convert\s+to\s+async|async\s+await)\b/.test(p)) {
    const res = astMakeAsync(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_async_transform',
        steps: ['AST Transform: async/Promise conversion', ...res.changes],
      };
    }
  }

  if (isJsTs && /\b(memoize|memoization|add\s+cache|cache\s+results)\b/.test(p)) {
    const res = astAddMemoization(activeCode);
    if (res.changes.length > 0) {
      return {
        rawOutput: `\`\`\`${language}\n${res.code}\n\`\`\``,
        intent: 'ast_memoization',
        steps: ['AST Transform: Map memoization', ...res.changes],
      };
    }
  }

  if (isJsTs && (mode === 'fix' || mode === 'refactor')) {
    const fixed = astAutoFix(activeCode);
    if (fixed.changes.length > 0) {
      const cmt = '//';
      const header =
        strictness === 'comments'
          ? `${fixed.changes.map((c) => `${cmt} FIX: ${c}`).join('\n')}\n`
          : '';
      return {
        rawOutput: `\`\`\`${language}\n${header}${fixed.code}\n\`\`\``,
        intent: mode === 'fix' ? 'ast_auto_fix' : 'ast_refactor',
        steps: [`AST Compiler pass (${fixed.changes.length} fixes)`, ...fixed.changes],
      };
    }
  }

  return null;
}

export function synthesizeCompositionalCode(params: {
  prompt: string;
  language: string;
}): IntelligenceOutcome | null {
  const { prompt, language } = params;
  const p = prompt.toLowerCase();

  // 1. Class synthesis: "Create a BankAccount class with deposit, withdraw, and getBalance"
  const classMatch =
    prompt.match(/\b([A-Z][A-Za-z0-9_]+)\s+class\b/) ||
    prompt.match(/\bclass\s+(?:for\s+|named\s+)?(?!in\b|with\b|using\b|that\b|for\b)([A-Za-z_]\w*)/i);
  if (classMatch && /\bclass\b/i.test(prompt)) {
    const className = toPascalCase(classMatch[1]);
    const methodsMatch = prompt.match(/\bwith\s+(?:methods?\s+)?([a-zA-Z0-9_,\s]+?)(?:\s+in\s+(?:typescript|python|javascript)|$)/i);
    const rawMethods = methodsMatch
      ? methodsMatch[1]
          .split(/,|\band\b/i)
          .map((m) => m.trim().replace(/[^a-zA-Z0-9_]/g, ''))
          .filter((m) => m.length > 1 && !['methods', 'method', 'a', 'the'].includes(m.toLowerCase()))
      : ['getState', 'update', 'reset'];

    const methods = rawMethods.length > 0 ? rawMethods : ['getState', 'update'];

    if (language === 'python') {
      const pyMethods = methods.map((m) => {
        const lm = m.toLowerCase();
        if (lm.includes('deposit') || lm.includes('add') || lm.includes('credit')) {
          return [
            `    def ${m}(self, amount: float) -> float:`,
            `        if amount <= 0:`,
            `            raise ValueError("amount must be positive")`,
            `        self._balance += amount`,
            `        return self._balance`,
          ].join('\n');
        }
        if (lm.includes('withdraw') || lm.includes('debit') || lm.includes('remove')) {
          return [
            `    def ${m}(self, amount: float) -> float:`,
            `        if amount <= 0:`,
            `            raise ValueError("amount must be positive")`,
            `        if amount > self._balance:`,
            `            raise ValueError("insufficient funds")`,
            `        self._balance -= amount`,
            `        return self._balance`,
          ].join('\n');
        }
        if (lm.includes('balance') || lm.includes('get')) {
          return [
            `    def ${m}(self) -> float:`,
            `        return self._balance`,
          ].join('\n');
        }
        return [
          `    def ${m}(self, value: object = None) -> dict:`,
          `        self._history.append({"action": "${m}", "value": value})`,
          `        return {"ok": True, "count": len(self._history)}`,
        ].join('\n');
      });

      const code = [
        '```python',
        `# file: ${className.toLowerCase()}.py`,
        `class ${className}:`,
        `    def __init__(self, initial_balance: float = 0.0) -> None:`,
        `        if initial_balance < 0:`,
        `            raise ValueError("initial_balance cannot be negative")`,
        `        self._balance: float = initial_balance`,
        `        self._history: list[dict] = []`,
        '',
        pyMethods.join('\n\n'),
        '',
        'if __name__ == "__main__":',
        `    instance = ${className}(100.0)`,
        `    print("Initialized ${className}:", instance.__dict__)`,
        '```',
      ].join('\n');

      return {
        rawOutput: code,
        intent: `class_synthesis(${className})`,
        steps: [`Parsed class \`${className}\` with methods [${methods.join(', ')}]`, 'Synthesized Python implementation with input guards'],
      };
    }

    const tsMethods = methods.map((m) => {
      const lm = m.toLowerCase();
      if (lm.includes('deposit') || lm.includes('add') || lm.includes('credit')) {
        return [
          `  ${m}(amount: number): number {`,
          `    if (amount <= 0) throw new Error("Amount must be positive");`,
          `    this.balance += amount;`,
          `    this.history.push({ action: "${m}", amount, at: Date.now() });`,
          `    return this.balance;`,
          `  }`,
        ].join('\n');
      }
      if (lm.includes('withdraw') || lm.includes('debit') || lm.includes('remove')) {
        return [
          `  ${m}(amount: number): number {`,
          `    if (amount <= 0) throw new Error("Amount must be positive");`,
          `    if (amount > this.balance) throw new Error("Insufficient funds");`,
          `    this.balance -= amount;`,
          `    this.history.push({ action: "${m}", amount, at: Date.now() });`,
          `    return this.balance;`,
          `  }`,
        ].join('\n');
      }
      if (lm.includes('balance') || lm.includes('get')) {
        return [
          `  ${m}(): number {`,
          `    return this.balance;`,
          `  }`,
        ].join('\n');
      }
      return [
        `  ${m}(payload?: unknown): { ok: boolean; entries: number } {`,
        `    this.history.push({ action: "${m}", payload, at: Date.now() });`,
        `    return { ok: true, entries: this.history.length };`,
        `  }`,
      ].join('\n');
    });

    const firstCall = methods[0]?.toLowerCase().includes('deposit')
      ? `account.${methods[0]}(50);`
      : `account.${methods[0]}();`;

    const code = [
      '```typescript',
      `// file: ${className}.ts`,
      `export interface ${className}Event {`,
      `  action: string;`,
      `  amount?: number;`,
      `  payload?: unknown;`,
      `  at: number;`,
      `}`,
      '',
      `export class ${className} {`,
      `  private balance: number;`,
      `  private readonly history: ${className}Event[] = [];`,
      '',
      `  constructor(initialBalance = 0) {`,
      `    if (initialBalance < 0) throw new Error("Initial balance cannot be negative");`,
      `    this.balance = initialBalance;`,
      `  }`,
      '',
      tsMethods.join('\n\n'),
      `}`,
      '',
      `const account = new ${className}(100);`,
      firstCall,
      `console.log(account);`,
      '```',
    ].join('\n');

    return {
      rawOutput: code,
      intent: `class_synthesis(${className})`,
      steps: [`Parsed class \`${className}\` with methods [${methods.join(', ')}]`, 'Synthesized typed TypeScript class + validation guards'],
    };
  }

  // 2. Dynamic SQL Schema Synthesis: "Create a SQL schema for users, orders, and products"
  if ((language === 'sql' || /\bsql\b|\bschema\b|\btables?\b/i.test(prompt)) && /\bfor\s+([a-z0-9_,\s]+)/i.test(prompt) && /\b(schema|tables?|database|ddl)\b/i.test(prompt)) {
    const forMatch = prompt.match(/\bfor\s+(?:an?\s+\w+\s+with\s+)?([a-z0-9_,\s]+?)(?:\s+in\s+sql|$)/i);
    const entities = (forMatch?.[1] ?? 'users, orders')
      .split(/,|\band\b/i)
      .map((e) => e.trim().toLowerCase().replace(/[^a-z0-9_]/g, ''))
      .filter((e) => e.length > 1 && !['with', 'and', 'the', 'app', 'system', 'ecommerce'].includes(e));

    const uniqueEntities = [...new Set(entities.length > 0 ? entities : ['users', 'orders'])].slice(0, 6);
    const tableBlocks = uniqueEntities.map((table) => {
      const singular = singularize(table);
      const fkCols: string[] = [];
      if (table === 'orders' || table === 'invoices' || table === 'payments') {
        if (uniqueEntities.includes('users')) fkCols.push('  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,');
        if (uniqueEntities.includes('customers')) fkCols.push('  customer_id BIGINT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,');
        if (uniqueEntities.includes('products')) fkCols.push('  product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,');
      }
      const domainCols =
        table === 'users' || table === 'customers'
          ? ['  email TEXT NOT NULL UNIQUE,', '  full_name TEXT NOT NULL,']
          : table === 'products' || table === 'items'
            ? ['  sku TEXT NOT NULL UNIQUE,', '  name TEXT NOT NULL,', '  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),']
            : table === 'orders'
              ? ['  quantity INTEGER NOT NULL CHECK (quantity > 0),', "  status TEXT NOT NULL DEFAULT 'pending',", '  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),']
              : [`  ${singular}_name TEXT NOT NULL,`, '  metadata JSONB NOT NULL DEFAULT \'{}\'::jsonb,'];

      return [
        `CREATE TABLE IF NOT EXISTS ${table} (`,
        `  id BIGSERIAL PRIMARY KEY,`,
        ...fkCols,
        ...domainCols,
        `  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `);`,
      ].join('\n');
    });

    return {
      rawOutput: ['```sql', '-- file: schema.sql', tableBlocks.join('\n\n'), '```'].join('\n'),
      intent: `sql_schema_synthesis(${uniqueEntities.join(',')})`,
      steps: [`Extracted entities [${uniqueEntities.join(', ')}]`, 'Generated normalized PostgreSQL DDL with constraints & foreign keys'],
    };
  }

  // 3. Resource-aware CRUD REST API Synthesis: "Build an Express REST API for books"
  const apiResourceMatch = prompt.match(/\b(?:rest\s*api|crud\s*api|api)\s+for\s+([a-zA-Z_]\w*)/i);
  if (apiResourceMatch) {
    const resourcePlural = apiResourceMatch[1].toLowerCase();
    const resourceSingular = singularize(resourcePlural);
    const typeName = toPascalCase(resourceSingular);

    return {
      rawOutput: [
        '```typescript',
        `// file: ${resourcePlural}Router.ts`,
        "import express from 'express';",
        '',
        `export interface ${typeName} {`,
        '  id: number;',
        '  name: string;',
        '  createdAt: string;',
        '}',
        '',
        'const app = express();',
        'app.use(express.json());',
        '',
        `const store: ${typeName}[] = [];`,
        'let nextId = 1;',
        '',
        `app.get('/api/${resourcePlural}', (_req, res) => {`,
        '  res.json({ items: store, total: store.length });',
        '});',
        '',
        `app.post('/api/${resourcePlural}', (req, res) => {`,
        "  const name = String(req.body?.name ?? '').trim();",
        "  if (!name) return res.status(400).json({ error: 'name is required' });",
        `  const record: ${typeName} = { id: nextId++, name, createdAt: new Date().toISOString() };`,
        '  store.push(record);',
        '  return res.status(201).json(record);',
        '});',
        '',
        `app.delete('/api/${resourcePlural}/:id', (req, res) => {`,
        '  const idx = store.findIndex((item) => item.id === Number(req.params.id));',
        `  if (idx === -1) return res.status(404).json({ error: '${typeName} not found' });`,
        '  store.splice(idx, 1);',
        '  return res.status(204).send();',
        '});',
        '',
        "app.listen(3000, '0.0.0.0', () => console.log('API ready on :3000'));",
        '```',
      ].join('\n'),
      intent: `rest_api_synthesis(${resourcePlural})`,
      steps: [`Extracted resource \`${resourcePlural}\` (${typeName})`, 'Synthesized typed Express CRUD endpoints + validation'],
    };
  }

  // 4. EventEmitter / PubSub
  if (/\b(event\s*emitter|pub\s*sub|pubsub|observer\s+pattern)\b/.test(p)) {
    return {
      rawOutput: [
        '```typescript',
        '// file: eventBus.ts',
        'type Listener<T> = (payload: T) => void;',
        '',
        'export class TypedEventBus<Events extends Record<string, unknown>> {',
        '  private listeners = new Map<keyof Events, Set<Listener<never>>>();',
        '',
        '  on<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void {',
        '    if (!this.listeners.has(event)) this.listeners.set(event, new Set());',
        '    this.listeners.get(event)!.add(fn as Listener<never>);',
        '    return () => this.off(event, fn);',
        '  }',
        '',
        '  off<K extends keyof Events>(event: K, fn: Listener<Events[K]>): void {',
        '    this.listeners.get(event)?.delete(fn as Listener<never>);',
        '  }',
        '',
        '  emit<K extends keyof Events>(event: K, payload: Events[K]): void {',
        '    for (const fn of this.listeners.get(event) ?? []) {',
        '      (fn as Listener<Events[K]>)(payload);',
        '    }',
        '  }',
        '}',
        '',
        'const bus = new TypedEventBus<{ ready: { port: number } }>();',
        'bus.on("ready", (e) => console.log("Listening on", e.port));',
        'bus.emit("ready", { port: 5173 });',
        '```',
      ].join('\n'),
      intent: 'pattern_synthesis(TypedEventBus)',
      steps: ['Matched typed Pub/Sub pattern', 'Generated generic TypedEventBus with unsubscribe handles'],
    };
  }

  // 5. Validation Function Synthesis: "validate email and password"
  if (/\bvalidat(e|or|ion)\b/.test(p) && /\b(email|password|phone|url|form)\b/.test(p)) {
    const checkEmail = /\bemail\b/.test(p);
    const checkPassword = /\bpassword\b/.test(p);
    const checkPhone = /\bphone\b/.test(p);
    const checkUrl = /\burl\b/.test(p);

    if (language === 'python') {
      const checks: string[] = [];
      if (checkEmail) checks.push('    if not re.match(r"^[\\w.%+-]+@[\\w.-]+\\.[A-Za-z]{2,}$", data.get("email", "")):\n        errors.append("Invalid email format")');
      if (checkPassword) checks.push('    pw = data.get("password", "")\n    if len(pw) < 8 or not any(c.isdigit() for c in pw):\n        errors.append("Password must be >= 8 chars with a digit")');
      if (checkPhone) checks.push('    if not re.match(r"^\\+?[0-9\\s-]{7,15}$", data.get("phone", "")):\n        errors.append("Invalid phone number")');
      if (checkUrl) checks.push('    if not re.match(r"^https?://[^\\s/$.?#].[^\\s]*$", data.get("url", "")):\n        errors.append("Invalid URL")');

      return {
        rawOutput: [
          '```python',
          '# file: validator.py',
          'import re',
          'from typing import Any',
          '',
          'def validate_payload(data: dict[str, Any]) -> dict[str, Any]:',
          '    errors: list[str] = []',
          ...checks,
          '    return {"valid": len(errors) == 0, "errors": errors}',
          '',
          'if __name__ == "__main__":',
          '    print(validate_payload({"email": "dev@example.com", "password": "secret123"}))',
          '```',
        ].join('\n'),
        intent: 'validator_synthesis',
        steps: ['Detected validation rules from prompt', 'Synthesized multi-field Python validator'],
      };
    }

    const checks: string[] = [];
    if (checkEmail) checks.push('  if (!/^[\\w.%+-]+@[\\w.-]+\\.[A-Za-z]{2,}$/.test(input.email ?? "")) errors.push("Invalid email format");');
    if (checkPassword) checks.push('  if ((input.password ?? "").length < 8 || !/\\d/.test(input.password ?? "")) errors.push("Password must be >= 8 chars and include a number");');
    if (checkPhone) checks.push('  if (!/^\\+?[0-9\\s-]{7,15}$/.test(input.phone ?? "")) errors.push("Invalid phone number");');
    if (checkUrl) checks.push('  if (!/^https?:\\/\\/[^\\s/$.?#].[^\\s]*$/.test(input.url ?? "")) errors.push("Invalid URL");');

    return {
      rawOutput: [
        '```typescript',
        '// file: validator.ts',
        'export interface ValidationInput {',
        ...(checkEmail ? ['  email?: string;'] : []),
        ...(checkPassword ? ['  password?: string;'] : []),
        ...(checkPhone ? ['  phone?: string;'] : []),
        ...(checkUrl ? ['  url?: string;'] : []),
        '}',
        '',
        'export function validateInput(input: ValidationInput): { valid: boolean; errors: string[] } {',
        '  const errors: string[] = [];',
        ...checks,
        '  return { valid: errors.length === 0, errors };',
        '}',
        '',
        'console.log(validateInput({ email: "dev@example.com", password: "secret123" }));',
        '```',
      ].join('\n'),
      intent: 'validator_synthesis',
      steps: ['Detected field constraints from prompt', 'Synthesized typed TypeScript validator'],
    };
  }

  // 6. Circuit Breaker resilience pattern synthesis
  if (/\b(circuit\s+breaker|fault\s+tolerance|resilience\s+policy)\b/.test(p)) {
    const steps = ['Detected resilience pattern intent: Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN)'];
    if (language === 'python') {
      const code = [
        '```python',
        '# file: circuit_breaker.py',
        'import time',
        'from enum import Enum',
        'from typing import Callable, TypeVar',
        '',
        'T = TypeVar("T")',
        '',
        'class CircuitState(str, Enum):',
        '    CLOSED = "CLOSED"',
        '    OPEN = "OPEN"',
        '    HALF_OPEN = "HALF_OPEN"',
        '',
        'class CircuitBreakerOpenError(RuntimeError):',
        '    pass',
        '',
        'class CircuitBreaker:',
        '    def __init__(self, failure_threshold: int = 3, reset_timeout_sec: float = 10.0) -> None:',
        '        self.failure_threshold = max(1, failure_threshold)',
        '        self.reset_timeout_sec = max(0.1, reset_timeout_sec)',
        '        self.state: CircuitState = CircuitState.CLOSED',
        '        self.failures: int = 0',
        '        self.opened_at: float = 0.0',
        '',
        '    def call(self, fn: Callable[[], T]) -> T:',
        '        now = time.monotonic()',
        '        if self.state == CircuitState.OPEN:',
        '            if now - self.opened_at >= self.reset_timeout_sec:',
        '                self.state = CircuitState.HALF_OPEN',
        '            else:',
        '                raise CircuitBreakerOpenError("Circuit breaker is OPEN")',
        '        try:',
        '            result = fn()',
        '            self.reset()',
        '            return result',
        '        except Exception:',
        '            self.failures += 1',
        '            if self.failures >= self.failure_threshold or self.state == CircuitState.HALF_OPEN:',
        '                self.state = CircuitState.OPEN',
        '                self.opened_at = time.monotonic()',
        '            raise',
        '',
        '    def reset(self) -> None:',
        '        self.state = CircuitState.CLOSED',
        '        self.failures = 0',
        '        self.opened_at = 0.0',
        '```',
      ].join('\n');
      return { rawOutput: code, intent: 'circuit_breaker_synthesis', steps };
    }

    const code = [
      '```typescript',
      '// file: circuitBreaker.ts',
      "export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';",
      '',
      'export interface CircuitBreakerOptions {',
      '  failureThreshold?: number;',
      '  resetTimeoutMs?: number;',
      '  halfOpenSuccessThreshold?: number;',
      '}',
      '',
      'export class CircuitBreaker {',
      "  private state: CircuitState = 'CLOSED';",
      '  private failureCount = 0;',
      '  private halfOpenSuccesses = 0;',
      '  private nextAttemptAt = 0;',
      '  private readonly failureThreshold: number;',
      '  private readonly resetTimeoutMs: number;',
      '  private readonly halfOpenSuccessThreshold: number;',
      '',
      '  constructor(options: CircuitBreakerOptions = {}) {',
      '    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);',
      '    this.resetTimeoutMs = Math.max(50, options.resetTimeoutMs ?? 5000);',
      '    this.halfOpenSuccessThreshold = Math.max(1, options.halfOpenSuccessThreshold ?? 1);',
      '  }',
      '',
      '  getState(): CircuitState {',
      "    if (this.state === 'OPEN' && Date.now() >= this.nextAttemptAt) {",
      "      this.state = 'HALF_OPEN';",
      '      this.halfOpenSuccesses = 0;',
      '    }',
      '    return this.state;',
      '  }',
      '',
      '  async execute<T>(action: () => Promise<T> | T): Promise<T> {',
      '    const current = this.getState();',
      "    if (current === 'OPEN') {",
      "      throw new Error('Circuit breaker is OPEN');",
      '    }',
      '    try {',
      '      const result = await action();',
      '      this.onSuccess();',
      '      return result;',
      '    } catch (error) {',
      '      this.onFailure();',
      '      throw error;',
      '    }',
      '  }',
      '',
      '  reset(): void {',
      "    this.state = 'CLOSED';",
      '    this.failureCount = 0;',
      '    this.halfOpenSuccesses = 0;',
      '    this.nextAttemptAt = 0;',
      '  }',
      '',
      '  private onSuccess(): void {',
      "    if (this.state === 'HALF_OPEN') {",
      '      this.halfOpenSuccesses += 1;',
      '      if (this.halfOpenSuccesses >= this.halfOpenSuccessThreshold) {',
      '        this.reset();',
      '      }',
      '      return;',
      '    }',
      '    this.failureCount = 0;',
      '  }',
      '',
      '  private onFailure(): void {',
      '    this.failureCount += 1;',
      "    if (this.state === 'HALF_OPEN' || this.failureCount >= this.failureThreshold) {",
      "      this.state = 'OPEN';",
      '      this.nextAttemptAt = Date.now() + this.resetTimeoutMs;',
      '    }',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'circuit_breaker_synthesis', steps };
  }

  // 7. Finite State Machine (FSM) / Workflow Engine synthesis
  if (/\b(state\s+machine|finite\s+state|fsm|workflow\s+engine)\b/.test(p)) {
    const steps = ['Detected Finite State Machine (FSM) synthesis intent'];
    if (language === 'python') {
      const code = [
        '```python',
        '# file: state_machine.py',
        'from typing import Dict, Generic, List, Tuple, TypeVar',
        '',
        'S = TypeVar("S", bound=str)',
        'E = TypeVar("E", bound=str)',
        '',
        'class StateMachine(Generic[S, E]):',
        '    def __init__(self, initial_state: S, transitions: Dict[Tuple[S, E], S]) -> None:',
        '        self._state: S = initial_state',
        '        self._transitions = dict(transitions)',
        '        self._history: List[Tuple[S, E, S]] = []',
        '',
        '    @property',
        '    def state(self) -> S:',
        '        return self._state',
        '',
        '    def can_transition(self, event: E) -> bool:',
        '        return (self._state, event) in self._transitions',
        '',
        '    def transition(self, event: E) -> S:',
        '        key = (self._state, event)',
        '        if key not in self._transitions:',
        '            raise ValueError(f"Invalid transition from {self._state!r} on event {event!r}")',
        '        next_state = self._transitions[key]',
        '        self._history.append((self._state, event, next_state))',
        '        self._state = next_state',
        '        return self._state',
        '',
        '    def history(self) -> List[Tuple[S, E, S]]:',
        '        return list(self._history)',
        '```',
      ].join('\n');
      return { rawOutput: code, intent: 'fsm_synthesis', steps };
    }

    const code = [
      '```typescript',
      '// file: stateMachine.ts',
      'export interface TransitionRecord<S extends string, E extends string> {',
      '  from: S;',
      '  event: E;',
      '  to: S;',
      '  timestamp: number;',
      '}',
      '',
      'export type TransitionTable<S extends string, E extends string> = {',
      '  [State in S]?: Partial<Record<E, S>>;',
      '};',
      '',
      'export class StateMachine<S extends string, E extends string> {',
      '  private currentState: S;',
      '  private readonly table: TransitionTable<S, E>;',
      '  private readonly historyLog: Array<TransitionRecord<S, E>> = [];',
      '',
      '  constructor(initialState: S, table: TransitionTable<S, E>) {',
      '    this.currentState = initialState;',
      '    this.table = table;',
      '  }',
      '',
      '  getState(): S {',
      '    return this.currentState;',
      '  }',
      '',
      '  canTransition(event: E): boolean {',
      '    const stateTransitions = this.table[this.currentState];',
      '    return Boolean(stateTransitions && stateTransitions[event]);',
      '  }',
      '',
      '  transition(event: E): S {',
      '    const nextState = this.table[this.currentState]?.[event];',
      '    if (!nextState) {',
      '      throw new Error(`Invalid transition from "${this.currentState}" on event "${event}"`);',
      '    }',
      '    const prev = this.currentState;',
      '    this.currentState = nextState;',
      '    this.historyLog.push({ from: prev, event, to: nextState, timestamp: Date.now() });',
      '    return this.currentState;',
      '  }',
      '',
      '  getHistory(): ReadonlyArray<TransitionRecord<S, E>> {',
      '    return this.historyLog;',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'fsm_synthesis', steps };
  }

  // 8. Topological Sort / DAG Task Scheduler synthesis
  if (/\b(topological\s+sort|dag\s+scheduler|task\s+scheduler|dependency\s+resolver|kahn)\b/.test(p)) {
    const steps = ["Detected DAG / Topological Sort synthesis intent (Kahn's in-degree algorithm + cycle detection)"];
    if (language === 'python') {
      const code = [
        '```python',
        '# file: dag_scheduler.py',
        'from collections import deque',
        'from typing import Dict, Iterable, List, Set, Tuple',
        '',
        'def topological_sort(nodes: Iterable[str], edges: Iterable[Tuple[str, str]]) -> List[str]:',
        '    """Return topological ordering where (u, v) means u must precede v."""',
        '    adj: Dict[str, Set[str]] = {n: set() for n in nodes}',
        '    in_degree: Dict[str, int] = {n: 0 for n in nodes}',
        '    for u, v in edges:',
        '        adj.setdefault(u, set())',
        '        adj.setdefault(v, set())',
        '        in_degree.setdefault(u, 0)',
        '        in_degree.setdefault(v, 0)',
        '        if v not in adj[u]:',
        '            adj[u].add(v)',
        '            in_degree[v] += 1',
        '',
        '    queue = deque(sorted(n for n, deg in in_degree.items() if deg == 0))',
        '    order: List[str] = []',
        '    while queue:',
        '        current = queue.popleft()',
        '        order.append(current)',
        '        for neighbor in sorted(adj[current]):',
        '            in_degree[neighbor] -= 1',
        '            if in_degree[neighbor] == 0:',
        '                queue.append(neighbor)',
        '',
        '    if len(order) != len(in_degree):',
        '        raise ValueError("Cycle detected in dependency graph")',
        '    return order',
        '```',
      ].join('\n');
      return { rawOutput: code, intent: 'dag_topological_sort', steps };
    }

    const code = [
      '```typescript',
      '// file: dagScheduler.ts',
      'export interface DagEdge {',
      '  from: string;',
      '  to: string;',
      '}',
      '',
      'export function topologicalSort(nodes: readonly string[], edges: readonly DagEdge[]): string[] {',
      '  const adj = new Map<string, Set<string>>();',
      '  const inDegree = new Map<string, number>();',
      '',
      '  for (const node of nodes) {',
      '    adj.set(node, new Set());',
      '    inDegree.set(node, 0);',
      '  }',
      '',
      '  for (const { from, to } of edges) {',
      '    if (!adj.has(from)) adj.set(from, new Set());',
      '    if (!adj.has(to)) adj.set(to, new Set());',
      '    if (!inDegree.has(from)) inDegree.set(from, 0);',
      '    if (!inDegree.has(to)) inDegree.set(to, 0);',
      '    const neighbors = adj.get(from)!;',
      '    if (!neighbors.has(to)) {',
      '      neighbors.add(to);',
      '      inDegree.set(to, (inDegree.get(to) ?? 0) + 1);',
      '    }',
      '  }',
      '',
      '  const queue: string[] = [];',
      '  for (const [node, deg] of inDegree.entries()) {',
      '    if (deg === 0) queue.push(node);',
      '  }',
      '  queue.sort();',
      '',
      '  const order: string[] = [];',
      '  while (queue.length > 0) {',
      '    const current = queue.shift()!;',
      '    order.push(current);',
      '    const nextNodes = Array.from(adj.get(current) ?? []).sort();',
      '    for (const neighbor of nextNodes) {',
      '      const nextDeg = (inDegree.get(neighbor) ?? 0) - 1;',
      '      inDegree.set(neighbor, nextDeg);',
      '      if (nextDeg === 0) {',
      '        queue.push(neighbor);',
      '      }',
      '    }',
      '  }',
      '',
      '  if (order.length !== inDegree.size) {',
      "    throw new Error('Cycle detected in DAG dependency graph');",
      '  }',
      '  return order;',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'dag_topological_sort', steps };
  }

  // 9. Union-Find / Disjoint Set synthesis
  if (/\b(union[\s-]*find|disjoint\s+set|kruskal)\b/.test(p)) {
    const steps = ['Detected Disjoint Set (Union-Find) synthesis with path compression and union by rank'];
    if (language === 'python') {
      const code = [
        '```python',
        '# file: disjoint_set.py',
        'from typing import Dict, Generic, Hashable, TypeVar',
        '',
        'T = TypeVar("T", bound=Hashable)',
        '',
        'class DisjointSet(Generic[T]):',
        '    def __init__(self) -> None:',
        '        self._parent: Dict[T, T] = {}',
        '        self._rank: Dict[T, int] = {}',
        '',
        '    def find(self, item: T) -> T:',
        '        if item not in self._parent:',
        '            self._parent[item] = item',
        '            self._rank[item] = 0',
        '            return item',
        '        if self._parent[item] != item:',
        '            self._parent[item] = self.find(self._parent[item])',
        '        return self._parent[item]',
        '',
        '    def union(self, a: T, b: T) -> bool:',
        '        root_a = self.find(a)',
        '        root_b = self.find(b)',
        '        if root_a == root_b:',
        '            return False',
        '        rank_a = self._rank[root_a]',
        '        rank_b = self._rank[root_b]',
        '        if rank_a < rank_b:',
        '            self._parent[root_a] = root_b',
        '        elif rank_a > rank_b:',
        '            self._parent[root_b] = root_a',
        '        else:',
        '            self._parent[root_b] = root_a',
        '            self._rank[root_a] += 1',
        '        return True',
        '',
        '    def connected(self, a: T, b: T) -> bool:',
        '        return self.find(a) == self.find(b)',
        '```',
      ].join('\n');
      return { rawOutput: code, intent: 'disjoint_set_synthesis', steps };
    }

    const code = [
      '```typescript',
      '// file: disjointSet.ts',
      'export class DisjointSet<T> {',
      '  private readonly parent = new Map<T, T>();',
      '  private readonly rank = new Map<T, number>();',
      '  private components = 0;',
      '',
      '  makeSet(item: T): void {',
      '    if (!this.parent.has(item)) {',
      '      this.parent.set(item, item);',
      '      this.rank.set(item, 0);',
      '      this.components += 1;',
      '    }',
      '  }',
      '',
      '  find(item: T): T {',
      '    this.makeSet(item);',
      '    const p = this.parent.get(item)!;',
      '    if (p !== item) {',
      '      const root = this.find(p);',
      '      this.parent.set(item, root);',
      '      return root;',
      '    }',
      '    return item;',
      '  }',
      '',
      '  union(a: T, b: T): boolean {',
      '    const rootA = this.find(a);',
      '    const rootB = this.find(b);',
      '    if (rootA === rootB) return false;',
      '',
      '    const rankA = this.rank.get(rootA) ?? 0;',
      '    const rankB = this.rank.get(rootB) ?? 0;',
      '    if (rankA < rankB) {',
      '      this.parent.set(rootA, rootB);',
      '    } else if (rankA > rankB) {',
      '      this.parent.set(rootB, rootA);',
      '    } else {',
      '      this.parent.set(rootB, rootA);',
      '      this.rank.set(rootA, rankA + 1);',
      '    }',
      '    this.components -= 1;',
      '    return true;',
      '  }',
      '',
      '  connected(a: T, b: T): boolean {',
      '    return this.find(a) === this.find(b);',
      '  }',
      '',
      '  getComponentCount(): number {',
      '    return this.components;',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'disjoint_set_synthesis', steps };
  }

  // 10. Cursor & Offset Pagination Engine synthesis
  if (/\b(cursor\s+pagination|offset\s+pagination|pagination\s+(?:helper|engine|utility)|paginate\s+items)\b/.test(p)) {
    const steps = ['Detected Cursor & Offset Pagination Engine synthesis'];
    const code = [
      '```typescript',
      '// file: pagination.ts',
      'export interface CursorPageRequest {',
      '  cursor?: string | null;',
      '  limit?: number;',
      '}',
      '',
      'export interface CursorPageResponse<T> {',
      '  items: T[];',
      '  nextCursor: string | null;',
      '  hasMore: boolean;',
      '  totalCount: number;',
      '}',
      '',
      'export function paginateByCursor<T extends { id: string }>(',
      '  records: readonly T[],',
      '  request: CursorPageRequest = {}',
      '): CursorPageResponse<T> {',
      '  const limit = Math.max(1, Math.min(100, request.limit ?? 20));',
      '  let startIndex = 0;',
      '  if (request.cursor) {',
      '    const idx = records.findIndex((item) => item.id === request.cursor);',
      '    startIndex = idx >= 0 ? idx + 1 : 0;',
      '  }',
      '  const slice = records.slice(startIndex, startIndex + limit);',
      '  const hasMore = startIndex + limit < records.length;',
      '  const nextCursor = hasMore && slice.length > 0 ? slice[slice.length - 1].id : null;',
      '  return {',
      '    items: slice,',
      '    nextCursor,',
      '    hasMore,',
      '    totalCount: records.length,',
      '  };',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'cursor_pagination_synthesis', steps };
  }

  // 11. HMAC-SHA256 Webhook Signature Verifier synthesis
  if (/\b(hmac|webhook\s+signature|verify\s+signature|signature\s+verification)\b/.test(p)) {
    const steps = ['Detected timing-safe HMAC-SHA256 webhook signature verifier synthesis'];
    const code = [
      '```typescript',
      '// file: webhookVerifier.ts',
      "import crypto from 'node:crypto';",
      '',
      'export function signWebhookPayload(payload: string, secret: string, timestampSec: number = Math.floor(Date.now() / 1000)): string {',
      '  const signedMessage = `${timestampSec}.${payload}`;',
      "  const digest = crypto.createHmac('sha256', secret).update(signedMessage, 'utf8').digest('hex');",
      '  return `t=${timestampSec},v1=${digest}`;',
      '}',
      '',
      'export function verifyWebhookSignature(',
      '  payload: string,',
      '  header: string,',
      '  secret: string,',
      '  toleranceSec = 300',
      '): boolean {',
      '  const parts = Object.fromEntries(',
      "    header.split(',').map((pair) => {",
      "      const [k, v] = pair.trim().split('=');",
      "      return [k, v ?? ''];",
      '    })',
      '  );',
      '  const timestamp = Number(parts.t);',
      '  const signature = parts.v1;',
      '  if (!Number.isFinite(timestamp) || !signature) return false;',
      '  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - timestamp);',
      '  if (ageSec > toleranceSec) return false;',
      '  const expected = crypto',
      "    .createHmac('sha256', secret)",
      "    .update(`${timestamp}.${payload}`, 'utf8')",
      "    .digest('hex');",
      "  const a = Buffer.from(signature, 'hex');",
      "  const b = Buffer.from(expected, 'hex');",
      '  return a.length === b.length && crypto.timingSafeEqual(a, b);',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'webhook_signature_synthesis', steps };
  }

  // 12. A* (A-Star) Grid Pathfinding synthesis
  if (/(?:\ba\*|\ba[\s-]*star\b|\bastar\b|\bpathfinding\b)/.test(p)) {
    const steps = ['Detected A* (A-Star) 2D grid pathfinding synthesis with Manhattan heuristic'];
    if (language === 'python') {
      const code = [
        '```python',
        '# file: astar_pathfinder.py',
        'import heapq',
        'from typing import Dict, List, Optional, Tuple',
        '',
        'Point = Tuple[int, int]',
        '',
        'def find_path_astar(grid: List[List[int]], start: Point, goal: Point) -> Optional[List[Point]]:',
        '    """Find shortest path on a 2D grid (0 = walkable, 1 = obstacle) using A*."""',
        '    rows = len(grid)',
        '    cols = len(grid[0]) if rows > 0 else 0',
        '    def heuristic(a: Point, b: Point) -> int:',
        '        return abs(a[0] - b[0]) + abs(a[1] - b[1])',
        '',
        '    open_heap: List[Tuple[int, Point]] = [(heuristic(start, goal), start)]',
        '    came_from: Dict[Point, Point] = {}',
        '    g_score: Dict[Point, int] = {start: 0}',
        '',
        '    while open_heap:',
        '        _, current = heapq.heappop(open_heap)',
        '        if current == goal:',
        '            path = [current]',
        '            while current in came_from:',
        '                current = came_from[current]',
        '                path.append(current)',
        '            return list(reversed(path))',
        '',
        '        r, c = current',
        '        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):',
        '            nr, nc = r + dr, c + dc',
        '            if 0 <= nr < rows and 0 <= nc < cols and grid[nr][nc] == 0:',
        '                neighbor = (nr, nc)',
        '                tentative_g = g_score[current] + 1',
        '                if tentative_g < g_score.get(neighbor, 10**9):',
        '                    came_from[neighbor] = current',
        '                    g_score[neighbor] = tentative_g',
        '                    f_score = tentative_g + heuristic(neighbor, goal)',
        '                    heapq.heappush(open_heap, (f_score, neighbor))',
        '    return None',
        '```',
      ].join('\n');
      return { rawOutput: code, intent: 'astar_pathfinding_synthesis', steps };
    }

    const code = [
      '```typescript',
      '// file: aStarPathfinder.ts',
      'export interface GridPoint {',
      '  row: number;',
      '  col: number;',
      '}',
      '',
      'export function findPathAStar(',
      '  grid: readonly (readonly number[])[],',
      '  start: GridPoint,',
      '  goal: GridPoint',
      '): GridPoint[] | null {',
      '  const rows = grid.length;',
      '  const cols = rows > 0 ? grid[0].length : 0;',
      '  const key = (p: GridPoint) => `${p.row},${p.col}`;',
      '  const heuristic = (a: GridPoint, b: GridPoint) => Math.abs(a.row - b.row) + Math.abs(a.col - b.col);',
      '',
      '  const open: Array<{ point: GridPoint; f: number }> = [{ point: start, f: heuristic(start, goal) }];',
      '  const cameFrom = new Map<string, GridPoint>();',
      '  const gScore = new Map<string, number>([[key(start), 0]]);',
      '  const closed = new Set<string>();',
      '',
      '  while (open.length > 0) {',
      '    open.sort((a, b) => a.f - b.f);',
      '    const current = open.shift()!.point;',
      '    const currentKey = key(current);',
      '    if (current.row === goal.row && current.col === goal.col) {',
      '      const path: GridPoint[] = [current];',
      '      let currKey = currentKey;',
      '      while (cameFrom.has(currKey)) {',
      '        const prev = cameFrom.get(currKey)!;',
      '        path.push(prev);',
      '        currKey = key(prev);',
      '      }',
      '      return path.reverse();',
      '    }',
      '    if (closed.has(currentKey)) continue;',
      '    closed.add(currentKey);',
      '',
      '    const dirs = [',
      '      { row: -1, col: 0 },',
      '      { row: 1, col: 0 },',
      '      { row: 0, col: -1 },',
      '      { row: 0, col: 1 },',
      '    ];',
      '    for (const d of dirs) {',
      '      const nr = current.row + d.row;',
      '      const nc = current.col + d.col;',
      '      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols || grid[nr][nc] !== 0) continue;',
      '      const neighbor: GridPoint = { row: nr, col: nc };',
      '      const nKey = key(neighbor);',
      '      if (closed.has(nKey)) continue;',
      '      const tentativeG = (gScore.get(currentKey) ?? Infinity) + 1;',
      '      if (tentativeG < (gScore.get(nKey) ?? Infinity)) {',
      '        cameFrom.set(nKey, current);',
      '        gScore.set(nKey, tentativeG);',
      '        open.push({ point: neighbor, f: tentativeG + heuristic(neighbor, goal) });',
      '      }',
      '    }',
      '  }',
      '  return null;',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'astar_pathfinding_synthesis', steps };
  }

  // 13. Bloom Filter (Probabilistic Set Membership) synthesis
  if (/\b(bloom\s+filter|probabilistic\s+set)\b/.test(p)) {
    const steps = ['Detected Bloom Filter probabilistic set membership synthesis with double hashing'];
    const code = [
      '```typescript',
      '// file: bloomFilter.ts',
      'export class BloomFilter {',
      '  private readonly bits: Uint32Array;',
      '  private readonly sizeBits: number;',
      '  private readonly hashCount: number;',
      '  private insertedCount = 0;',
      '',
      '  constructor(sizeBits = 2048, hashCount = 4) {',
      '    this.sizeBits = Math.max(64, sizeBits);',
      '    this.hashCount = Math.max(1, hashCount);',
      '    this.bits = new Uint32Array(Math.ceil(this.sizeBits / 32));',
      '  }',
      '',
      '  add(value: string): void {',
      '    for (let i = 0; i < this.hashCount; i++) {',
      '      const bitIndex = this.nthHash(value, i);',
      '      this.bits[bitIndex >>> 5] |= 1 << (bitIndex & 31);',
      '    }',
      '    this.insertedCount += 1;',
      '  }',
      '',
      '  mightContain(value: string): boolean {',
      '    for (let i = 0; i < this.hashCount; i++) {',
      '      const bitIndex = this.nthHash(value, i);',
      '      if ((this.bits[bitIndex >>> 5] & (1 << (bitIndex & 31))) === 0) {',
      '        return false;',
      '      }',
      '    }',
      '    return true;',
      '  }',
      '',
      '  estimatedFalsePositiveRate(): number {',
      '    const exp = Math.exp((-this.hashCount * this.insertedCount) / this.sizeBits);',
      '    return Number(Math.pow(1 - exp, this.hashCount).toFixed(6));',
      '  }',
      '',
      '  private nthHash(value: string, seed: number): number {',
      '    let h1 = 2166136261 ^ seed;',
      '    let h2 = 16777619 ^ (seed * 31);',
      '    for (let i = 0; i < value.length; i++) {',
      '      const ch = value.charCodeAt(i);',
      '      h1 = Math.imul(h1 ^ ch, 16777619);',
      '      h2 = Math.imul(h2 ^ ch, 1099511627);',
      '    }',
      '    const combined = (h1 + Math.imul(seed, h2)) >>> 0;',
      '    return combined % this.sizeBits;',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'bloom_filter_synthesis', steps };
  }

  // 14. Consistent Hashing Ring with Virtual Nodes synthesis
  if (/\b(consistent\s+hash(?:ing)?|hash\s+ring)\b/.test(p)) {
    const steps = ['Detected Consistent Hashing Ring synthesis with virtual nodes and binary search lookup'];
    const code = [
      '```typescript',
      '// file: consistentHashRing.ts',
      'export class ConsistentHashRing {',
      '  private readonly replicas: number;',
      '  private readonly ring = new Map<number, string>();',
      '  private sortedKeys: number[] = [];',
      '',
      '  constructor(nodes: readonly string[] = [], replicas = 50) {',
      '    this.replicas = Math.max(1, replicas);',
      '    for (const node of nodes) {',
      '      this.addNode(node);',
      '    }',
      '  }',
      '',
      '  addNode(node: string): void {',
      '    for (let i = 0; i < this.replicas; i++) {',
      '      const hash = this.hash(`${node}#${i}`);',
      '      this.ring.set(hash, node);',
      '    }',
      '    this.sortedKeys = Array.from(this.ring.keys()).sort((a, b) => a - b);',
      '  }',
      '',
      '  removeNode(node: string): void {',
      '    for (let i = 0; i < this.replicas; i++) {',
      '      const hash = this.hash(`${node}#${i}`);',
      '      this.ring.delete(hash);',
      '    }',
      '    this.sortedKeys = Array.from(this.ring.keys()).sort((a, b) => a - b);',
      '  }',
      '',
      '  getNode(key: string): string | null {',
      '    if (this.sortedKeys.length === 0) return null;',
      '    const hash = this.hash(key);',
      '    let low = 0;',
      '    let high = this.sortedKeys.length - 1;',
      '    while (low <= high) {',
      '      const mid = (low + high) >>> 1;',
      '      if (this.sortedKeys[mid] >= hash) {',
      '        high = mid - 1;',
      '      } else {',
      '        low = mid + 1;',
      '      }',
      '    }',
      '    const idx = low < this.sortedKeys.length ? low : 0;',
      '    return this.ring.get(this.sortedKeys[idx]) ?? null;',
      '  }',
      '',
      '  private hash(input: string): number {',
      '    let h = 2166136261;',
      '    for (let i = 0; i < input.length; i++) {',
      '      h ^= input.charCodeAt(i);',
      '      h = Math.imul(h, 16777619);',
      '    }',
      '    return h >>> 0;',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'consistent_hash_ring_synthesis', steps };
  }

  // 15. Async Mutex & Semaphore Concurrency Primitives synthesis
  if (/\b(async\s*mutex|async\s*semaphore|mutex|semaphore|read[\s-]*write\s+lock|rwlock|async\s+lock)\b/.test(p)) {
    const steps = ['Detected AsyncSemaphore & AsyncMutex concurrency synchronization primitives synthesis'];
    const code = [
      '```typescript',
      '// file: concurrencyLocks.ts',
      'export class AsyncSemaphore {',
      '  private permits: number;',
      '  private readonly waiters: Array<() => void> = [];',
      '',
      '  constructor(permits = 1) {',
      '    this.permits = Math.max(1, permits);',
      '  }',
      '',
      '  async acquire(): Promise<() => void> {',
      '    if (this.permits > 0) {',
      '      this.permits -= 1;',
      '      return () => this.release();',
      '    }',
      '    await new Promise<void>((resolve) => {',
      '      this.waiters.push(resolve);',
      '    });',
      '    return () => this.release();',
      '  }',
      '',
      '  async runExclusive<T>(task: () => Promise<T> | T): Promise<T> {',
      '    const release = await this.acquire();',
      '    try {',
      '      return await task();',
      '    } finally {',
      '      release();',
      '    }',
      '  }',
      '',
      '  private release(): void {',
      '    const next = this.waiters.shift();',
      '    if (next) {',
      '      next();',
      '    } else {',
      '      this.permits += 1;',
      '    }',
      '  }',
      '}',
      '',
      'export class AsyncMutex extends AsyncSemaphore {',
      '  constructor() {',
      '    super(1);',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'concurrency_locks_synthesis', steps };
  }

  // 16. Merkle Tree & Cryptographic Proof Verifier synthesis
  if (/\b(merkle\s+tree|merkle\s+proof|hash\s+tree)\b/.test(p)) {
    const steps = ['Detected SHA-256 Merkle Tree & proof verification synthesis'];
    const code = [
      '```typescript',
      '// file: merkleTree.ts',
      "import crypto from 'node:crypto';",
      '',
      'export interface MerkleProofStep {',
      "  position: 'left' | 'right';",
      '  hash: string;',
      '}',
      '',
      'function sha256(data: string): string {',
      "  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');",
      '}',
      '',
      'export class MerkleTree {',
      '  private readonly layers: string[][] = [];',
      '',
      '  constructor(leaves: readonly string[]) {',
      '    const initial = leaves.map((leaf) => sha256(leaf));',
      '    this.layers.push(initial);',
      '    let current = initial;',
      '    while (current.length > 1) {',
      '      const next: string[] = [];',
      '      for (let i = 0; i < current.length; i += 2) {',
      '        const left = current[i];',
      '        const right = current[i + 1] ?? left;',
      '        next.push(sha256(left + right));',
      '      }',
      '      this.layers.push(next);',
      '      current = next;',
      '    }',
      '  }',
      '',
      '  getRoot(): string | null {',
      '    const top = this.layers[this.layers.length - 1];',
      '    return top && top.length > 0 ? top[0] : null;',
      '  }',
      '',
      '  getProof(index: number): MerkleProofStep[] {',
      '    const proof: MerkleProofStep[] = [];',
      '    let idx = index;',
      '    for (let level = 0; level < this.layers.length - 1; level++) {',
      '      const layer = this.layers[level];',
      '      const isRightNode = idx % 2 === 1;',
      '      const siblingIdx = isRightNode ? idx - 1 : idx + 1;',
      '      const siblingHash = layer[siblingIdx] ?? layer[idx];',
      "      proof.push({ position: isRightNode ? 'left' : 'right', hash: siblingHash });",
      '      idx = Math.floor(idx / 2);',
      '    }',
      '    return proof;',
      '  }',
      '',
      '  static verifyProof(leaf: string, proof: readonly MerkleProofStep[], root: string): boolean {',
      '    let computed = sha256(leaf);',
      '    for (const step of proof) {',
      "      computed = step.position === 'left' ? sha256(step.hash + computed) : sha256(computed + step.hash);",
      '    }',
      '    return computed === root;',
      '  }',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'merkle_tree_synthesis', steps };
  }

  // 17. Cron Expression Parser & Schedule Matcher synthesis
  if (/\b(cron\s+(?:expression\s+)?parser|parse\s+cron|cron\s+schedule|cron\s+matcher)\b/.test(p)) {
    const steps = ['Detected 5-field Cron Expression Parser & Date Matcher synthesis'];
    const code = [
      '```typescript',
      '// file: cronParser.ts',
      'export interface ParsedCron {',
      '  minutes: Set<number>;',
      '  hours: Set<number>;',
      '  daysOfMonth: Set<number>;',
      '  months: Set<number>;',
      '  daysOfWeek: Set<number>;',
      '}',
      '',
      'function parseField(field: string, min: number, max: number): Set<number> {',
      '  const values = new Set<number>();',
      "  for (const part of field.split(',')) {",
      "    const [rangePart, stepStr] = part.trim().split('/');",
      '    const step = stepStr ? Math.max(1, Number(stepStr)) : 1;',
      "    if (rangePart === '*') {",
      '      for (let v = min; v <= max; v += step) values.add(v);',
      "    } else if (rangePart.includes('-')) {",
      "      const [startStr, endStr] = rangePart.split('-');",
      '      const start = Math.max(min, Number(startStr));',
      '      const end = Math.min(max, Number(endStr));',
      '      for (let v = start; v <= end; v += step) values.add(v);',
      '    } else {',
      '      const num = Number(rangePart);',
      '      if (Number.isInteger(num) && num >= min && num <= max) values.add(num);',
      '    }',
      '  }',
      '  return values;',
      '}',
      '',
      'export function parseCronExpression(expression: string): ParsedCron {',
      '  const fields = expression.trim().split(/\\s+/);',
      '  if (fields.length !== 5) {',
      "    throw new Error('Expected 5 cron fields: minute hour dayOfMonth month dayOfWeek');",
      '  }',
      '  return {',
      '    minutes: parseField(fields[0], 0, 59),',
      '    hours: parseField(fields[1], 0, 23),',
      '    daysOfMonth: parseField(fields[2], 1, 31),',
      '    months: parseField(fields[3], 1, 12),',
      '    daysOfWeek: parseField(fields[4], 0, 6),',
      '  };',
      '}',
      '',
      'export function matchesCron(expression: string, date: Date): boolean {',
      '  const parsed = parseCronExpression(expression);',
      '  return (',
      '    parsed.minutes.has(date.getUTCMinutes()) &&',
      '    parsed.hours.has(date.getUTCHours()) &&',
      '    parsed.daysOfMonth.has(date.getUTCDate()) &&',
      '    parsed.months.has(date.getUTCMonth() + 1) &&',
      '    parsed.daysOfWeek.has(date.getUTCDay())',
      '  );',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'cron_parser_synthesis', steps };
  }

  // 18. Typed React Custom Hooks Suite synthesis
  if (/\b(usedebounce|uselocalstorage|useasync|custom\s+react\s+hooks?)\b/.test(p)) {
    const steps = ['Detected typed React custom hooks synthesis (useDebounce, useLocalStorage, useAsync)'];
    const code = [
      '```typescript',
      '// file: useCustomHooks.ts',
      "import { useCallback, useEffect, useState } from 'react';",
      '',
      'export function useDebounce<T>(value: T, delayMs = 300): T {',
      '  const [debounced, setDebounced] = useState<T>(value);',
      '  useEffect(() => {',
      '    const timer = setTimeout(() => setDebounced(value), delayMs);',
      '    return () => clearTimeout(timer);',
      '  }, [value, delayMs]);',
      '  return debounced;',
      '}',
      '',
      'export function useLocalStorage<T>(key: string, initialValue: T): [T, (next: T) => void] {',
      '  const [stored, setStored] = useState<T>(() => {',
      "    if (typeof window === 'undefined') return initialValue;",
      '    try {',
      '      const raw = window.localStorage.getItem(key);',
      '      return raw !== null ? (JSON.parse(raw) as T) : initialValue;',
      '    } catch {',
      '      return initialValue;',
      '    }',
      '  });',
      '',
      '  const setValue = useCallback(',
      '    (next: T) => {',
      '      setStored(next);',
      '      try {',
      "        if (typeof window !== 'undefined') {",
      '          window.localStorage.setItem(key, JSON.stringify(next));',
      '        }',
      '      } catch {',
      '        // Ignore storage quota errors',
      '      }',
      '    },',
      '    [key]',
      '  );',
      '',
      '  return [stored, setValue];',
      '}',
      '```',
    ].join('\n');
    return { rawOutput: code, intent: 'react_custom_hooks_synthesis', steps };
  }

  return null;
}
