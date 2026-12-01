import {
  astAddErrorHandling,
  astAddMemoization,
  astAutoFix,
  astConvertJsTsToPython,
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

  if (/\bconvert\s+(to|into)\s+python\b/.test(p) && isJsTs) {
    const res = astConvertJsTsToPython(activeCode);
    return {
      rawOutput: `\`\`\`python\n# file: main.py\n${res.code}\n\`\`\``,
      intent: 'cross_language_transpile',
      steps: ['AST Intent: convert JS/TS -> Python', ...res.changes],
    };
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

  return null;
}
