/**
 * The engine behind general chat when nothing is configured: no API key, no
 * browser-hosted model, no network.
 *
 * There is no language model here and this file never pretends otherwise. It is a
 * deterministic responder: it answers in full the questions it can answer exactly
 * (arithmetic, unit conversion, date/time, text transforms, explanations of
 * well-established concepts, and a walk-through of code you paste), and otherwise
 * says plainly what it cannot do and how to get a full model — the keyless
 * `free` provider in Settings costs nothing and needs no sign-up.
 *
 * Anything that would require inventing facts — current events, people, prices,
 * opinions — is refused rather than guessed. A vague answer that looks like a
 * model reply is worse than an honest boundary, because on a phone the user
 * cannot tell them apart.
 */
import { analyzeCode, type CodeAnalysis } from './analyzer.js';
import type { ConversationTurn } from './types.js';

export interface OfflineChatResult {
  content: string;
  /** Short machine-readable label for the trace, e.g. `offline:math`. */
  intent: string;
}

const PROMPT_LIMIT = 24_000;

/** Normalizes a prompt for matching: lowercase, no apostrophes, single spaces. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\w\s+\-*/%^().:=$<>'#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word match so `cat` does not fire on `category`. */
function mentions(haystack: string, phrase: string): boolean {
  const pattern = new RegExp(`(^|\\s)${escapeRegExp(phrase)}(s|es|ed|ing)?($|\\s)`);
  return pattern.test(haystack);
}

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

type Token = { type: 'number'; value: number } | { type: 'op'; value: string } | { type: 'name'; value: string };

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  log: Math.log,
  ln: Math.log,
  log10: Math.log10,
  exp: Math.exp,
};

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

function tokenizeExpression(input: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < input.length && /[0-9._]/.test(input[j])) j++;
      const raw = input.slice(i, j).replace(/_/g, '');
      if (!/^\d*\.?\d+$|^\d+\.$/.test(raw)) return null;
      tokens.push({ type: 'number', value: Number(raw) });
      i = j;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      while (j < input.length && /[a-zA-Z0-9]/.test(input[j])) j++;
      tokens.push({ type: 'name', value: input.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if ('+-*/%^()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    return null;
  }
  return tokens.length > 0 ? tokens : null;
}

/**
 * Recursive-descent evaluator. `eval` is never used: the input arrives over the
 * network (and from the browser console), so it is parsed, not executed.
 */
function evaluateTokens(tokens: Token[]): number | null {
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (value: string) => {
    const token = peek();
    return token?.type === 'op' && token.value === value;
  };

  function parseExpression(): number {
    let left = parseTerm();
    while (isOp('+') || isOp('-')) {
      const op = (tokens[pos++] as { value: string }).value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseUnary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = (tokens[pos++] as { value: string }).value;
      const right = parseUnary();
      if (op === '*') left *= right;
      else if (op === '/') {
        if (right === 0) throw new Error('division by zero');
        left /= right;
      } else left %= right;
    }
    return left;
  }

  function parseUnary(): number {
    if (isOp('-')) {
      pos++;
      return -parseUnary();
    }
    if (isOp('+')) {
      pos++;
      return parseUnary();
    }
    return parsePower();
  }

  function parsePower(): number {
    const base = parseAtom();
    if (isOp('^')) {
      pos++;
      // Right-associative, and the exponent may be signed: 2^-1.
      return base ** parseUnary();
    }
    return base;
  }

  function parseAtom(): number {
    const token = peek();
    if (!token) throw new Error('unexpected end of expression');
    if (token.type === 'number') {
      pos++;
      return token.value;
    }
    if (token.type === 'name') {
      pos++;
      const name = token.value;
      if (isOp('(')) {
        pos++;
        const args: number[] = [];
        if (!isOp(')')) {
          args.push(parseExpression());
          while (isOp(',')) {
            pos++;
            args.push(parseExpression());
          }
        }
        if (!isOp(')')) throw new Error('missing closing parenthesis');
        pos++;
        const fn = FUNCTIONS[name];
        if (!fn) throw new Error(`unknown function ${name}`);
        return fn(...args);
      }
      if (name in CONSTANTS) return CONSTANTS[name];
      throw new Error(`unknown name ${name}`);
    }
    if (token.type === 'op' && token.value === '(') {
      pos++;
      const value = parseExpression();
      if (!isOp(')')) throw new Error('missing closing parenthesis');
      pos++;
      return value;
    }
    throw new Error(`unexpected ${token.value}`);
  }

  try {
    const value = parseExpression();
    if (pos !== tokens.length) return null;
    if (!Number.isFinite(value)) return null;
    return value;
  } catch {
    return null;
  }
}

/** Trims float noise without turning 1e21 into a wall of digits. */
function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  if (Math.abs(value) >= 1e15 || (Math.abs(value) < 1e-6 && value !== 0)) {
    return value.toExponential(6);
  }
  return String(Number(value.toFixed(10)));
}

/** Pulls the expression out of "what is 12 * (3 + 4)?" style prompts. */
function extractExpression(prompt: string): string | null {
  const normalized = normalize(prompt)
    .replace(/^(what is|whats|what's|calculate|compute|solve|evaluate|how much is)\s+/, '')
    .replace(/\s*(please)?\??$/, '')
    .replace(/,/g, '');
  if (!normalized) return null;
  // Only accept input made of maths characters, so ordinary sentences never
  // reach the parser and produce a nonsense number.
  if (!/^[\d\s+\-*/%^().a-z]+$/.test(normalized)) return null;
  if (!/[+\-*/%^]/.test(normalized) && !/sqrt|abs|round|floor|ceil|min|max|log|sin|cos|tan/.test(normalized)) {
    return null;
  }
  return normalized;
}

function tryMath(prompt: string): OfflineChatResult | null {
  // "15% of 60" is common enough to deserve its own path.
  const percentOf = normalize(prompt).match(/(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/);
  if (percentOf) {
    const [, percent, whole] = percentOf;
    const value = (Number(percent) / 100) * Number(whole);
    return {
      content: `${percent}% of ${whole} is **${formatNumber(value)}**.\n\nThat is ${percent} ÷ 100 × ${whole} = ${formatNumber(
        Number(percent) / 100
      )} × ${whole}.`,
      intent: 'offline:math',
    };
  }

  const expression = extractExpression(prompt);
  if (!expression) return null;
  const tokens = tokenizeExpression(expression);
  if (!tokens) return null;
  const value = evaluateTokens(tokens);
  if (value === null) return null;

  return {
    content: `**${formatNumber(value)}**\n\nWorked from \`${expression.replace(/\s+/g, ' ').trim()}\`. Standard order of operations applies; \`^\` is exponentiation.`,
    intent: 'offline:math',
  };
}

// ---------------------------------------------------------------------------
// Unit conversion
// ---------------------------------------------------------------------------

interface Unit {
  id: string;
  dimension: 'length' | 'mass' | 'temperature' | 'volume' | 'speed' | 'time' | 'data';
  /** Multiplier to the dimension's base unit (ignored for temperature). */
  factor: number;
  /** How the unit is written in an answer. */
  symbol: string;
  names: string[];
}

const UNITS: Unit[] = [
  { id: 'km', dimension: 'length', factor: 1000, symbol: 'km', names: ['km', 'kilometre', 'kilometres', 'kilometer', 'kilometers'] },
  { id: 'm', dimension: 'length', factor: 1, symbol: 'm', names: ['m', 'metre', 'metres', 'meter', 'meters'] },
  { id: 'cm', dimension: 'length', factor: 0.01, symbol: 'cm', names: ['cm', 'centimetre', 'centimetres', 'centimeter', 'centimeters'] },
  { id: 'mm', dimension: 'length', factor: 0.001, symbol: 'mm', names: ['mm', 'millimetre', 'millimetres', 'millimeter', 'millimeters'] },
  { id: 'mi', dimension: 'length', factor: 1609.344, symbol: 'mi', names: ['mi', 'mile', 'miles'] },
  { id: 'ft', dimension: 'length', factor: 0.3048, symbol: 'ft', names: ['ft', 'foot', 'feet'] },
  { id: 'in', dimension: 'length', factor: 0.0254, symbol: 'in', names: ['in', 'inch', 'inches'] },
  { id: 'yd', dimension: 'length', factor: 0.9144, symbol: 'yd', names: ['yd', 'yard', 'yards'] },
  { id: 'kg', dimension: 'mass', factor: 1, symbol: 'kg', names: ['kg', 'kilogram', 'kilograms'] },
  { id: 'g', dimension: 'mass', factor: 0.001, symbol: 'g', names: ['g', 'gram', 'grams'] },
  { id: 'lb', dimension: 'mass', factor: 0.45359237, symbol: 'lb', names: ['lb', 'lbs', 'pound', 'pounds'] },
  { id: 'oz', dimension: 'mass', factor: 0.028349523125, symbol: 'oz', names: ['oz', 'ounce', 'ounces'] },
  { id: 'c', dimension: 'temperature', factor: 1, symbol: '°C', names: ['c', 'celsius', 'centigrade', '°c'] },
  { id: 'f', dimension: 'temperature', factor: 1, symbol: '°F', names: ['f', 'fahrenheit', '°f'] },
  { id: 'k', dimension: 'temperature', factor: 1, symbol: 'K', names: ['kelvin', 'k'] },
  { id: 'l', dimension: 'volume', factor: 1, symbol: 'L', names: ['l', 'litre', 'litres', 'liter', 'liters'] },
  { id: 'ml', dimension: 'volume', factor: 0.001, symbol: 'mL', names: ['ml', 'millilitre', 'millilitres', 'milliliter', 'milliliters'] },
  { id: 'gal', dimension: 'volume', factor: 3.785411784, symbol: 'gal', names: ['gal', 'gallon', 'gallons'] },
  { id: 'kmh', dimension: 'speed', factor: 1, symbol: 'km/h', names: ['kmh', 'kph', 'km/h'] },
  { id: 'mph', dimension: 'speed', factor: 1.609344, symbol: 'mph', names: ['mph'] },
  { id: 's', dimension: 'time', factor: 1, symbol: 's', names: ['second', 'seconds', 'sec', 'secs', 's'] },
  { id: 'min', dimension: 'time', factor: 60, symbol: 'min', names: ['minute', 'minutes', 'min', 'mins'] },
  { id: 'h', dimension: 'time', factor: 3600, symbol: 'h', names: ['hour', 'hours', 'hr', 'hrs', 'h'] },
  { id: 'day', dimension: 'time', factor: 86_400, symbol: 'days', names: ['day', 'days'] },
  { id: 'week', dimension: 'time', factor: 604_800, symbol: 'weeks', names: ['week', 'weeks'] },
  { id: 'mb', dimension: 'data', factor: 1, symbol: 'MB', names: ['mb', 'megabyte', 'megabytes'] },
  { id: 'gb', dimension: 'data', factor: 1000, symbol: 'GB', names: ['gb', 'gigabyte', 'gigabytes'] },
  { id: 'tb', dimension: 'data', factor: 1_000_000, symbol: 'TB', names: ['tb', 'terabyte', 'terabytes'] },
];

function findUnit(text: string): Unit | undefined {
  // Longest name first so "kilometres" wins over "metres".
  const candidates = UNITS.flatMap((unit) => unit.names.map((name) => ({ unit, name }))).sort(
    (a, b) => b.name.length - a.name.length
  );
  for (const { unit, name } of candidates) {
    if (mentions(text, name)) return unit;
  }
  return undefined;
}

function convertTemperature(value: number, from: string, to: string): number | null {
  const toCelsius = (v: number, unit: string) =>
    unit === 'c' ? v : unit === 'f' ? ((v - 32) * 5) / 9 : v - 273.15;
  const fromCelsius = (v: number, unit: string) =>
    unit === 'c' ? v : unit === 'f' ? (v * 9) / 5 + 32 : v + 273.15;
  const known = ['c', 'f', 'k'];
  if (!known.includes(from) || !known.includes(to)) return null;
  return fromCelsius(toCelsius(value, from), to);
}

function tryConversion(prompt: string): OfflineChatResult | null {
  const text = normalize(prompt);
  const amount = text.match(/(-?\d+(?:\.\d+)?)\s*([a-z°/]+)?/);
  if (!amount) return null;
  const value = Number(amount[1]);
  if (!Number.isFinite(value)) return null;

  // Split on "to"/"in"/"into"/"->" so each side is searched for a unit.
  const parts = text.split(/\s+(?:to|in|into|as|->|=)\s+/);
  if (parts.length < 2) return null;
  const fromText = parts[0];
  const toText = parts.slice(1).join(' ');
  if (!fromText.includes(amount[1])) return null;

  const from = findUnit(fromText);
  const to = findUnit(toText);
  if (!from || !to || from.dimension !== to.dimension) return null;

  const converted =
    from.dimension === 'temperature'
      ? convertTemperature(value, from.id, to.id)
      : (value * from.factor) / to.factor;
  if (converted === null) return null;

  return {
    content: `${formatNumber(value)} ${from.symbol} = **${formatNumber(converted)} ${to.symbol}**\n\n${
      from.dimension === 'temperature'
        ? 'Converted through Celsius, so it works in both directions.'
        : `One ${from.symbol} is ${formatNumber(from.factor / to.factor)} ${to.symbol}.`
    }`,
    intent: 'offline:convert',
  };
}

// ---------------------------------------------------------------------------
// Date and time
// ---------------------------------------------------------------------------

function tryDateTime(prompt: string): OfflineChatResult | null {
  const text = normalize(prompt);
  const asksTime = /\b(what time|what's the time|whats the time|current time|time is it)\b/.test(text);
  const asksDate = /\b(what('s| is)? the date|what day is (it|today)|today's date|todays date|current date)\b/.test(
    text
  );
  if (!asksTime && !asksDate) return null;

  const now = new Date();
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const date = now.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const lines: string[] = [];
  if (asksTime) lines.push(`It is **${time}** on this device.`);
  if (asksDate) lines.push(`Today is **${date}**.`);
  lines.push(`Both come from your phone's own clock (${zone}), read locally — no network request is involved.`);
  return { content: lines.join('\n\n'), intent: 'offline:time' };
}

// ---------------------------------------------------------------------------
// Text utilities
// ---------------------------------------------------------------------------

function tryTextUtility(prompt: string): OfflineChatResult | null {
  const text = normalize(prompt);

  const countWords = text.match(/\bhow many (words|characters|letters|lines)\b/);
  if (countWords) {
    const quoted = prompt.match(/["“”'`]([^"“”'`]{1,4000})["“”'`]/);
    if (!quoted) {
      return {
        content:
          'Paste the text inside quotes — for example: `how many words in "the quick brown fox jumps"` — and I will count it.',
        intent: 'offline:text',
      };
    }
    const body = quoted[1];
    const kind = countWords[1];
    const value =
      kind === 'words'
        ? body.trim().split(/\s+/).filter(Boolean).length
        : kind === 'lines'
          ? body.split(/\r?\n/).length
          : kind === 'letters'
            ? (body.match(/[a-zA-Z]/g) ?? []).length
            : body.length;
    return {
      content: `That text has **${value} ${kind}**. Counted directly from your string${
        kind === 'words' || kind === 'characters' ? '' : ' with every line ending preserved'
      }.`,
      intent: 'offline:text',
    };
  }

  const transform = text.match(/^(reverse|uppercase|lowercase|upper case|lower case)\b/);
  if (transform) {
    const quoted = prompt.match(/["“”'`]([^"“”'`]{1,4000})["“”'`]/);
    if (!quoted) {
      return {
        content: 'Wrap the text in quotes — `reverse "hello world"` — and I will return the transformed result.',
        intent: 'offline:text',
      };
    }
    const body = quoted[1];
    const kind = transform[1];
    const result =
      kind === 'reverse'
        ? Array.from(body).reverse().join('')
        : kind.startsWith('upper')
          ? body.toUpperCase()
          : body.toLowerCase();
    return { content: `\`${result}\``, intent: 'offline:text' };
  }

  const palindrome = /\bpalindrome\b/.test(text);
  if (palindrome) {
    const quoted = prompt.match(/["“”'`]([^"“”'`]{1,4000})["“”'`]/);
    if (quoted) {
      const cleaned = quoted[1].toLowerCase().replace(/[^a-z0-9]/g, '');
      const isPalindrome = cleaned === Array.from(cleaned).reverse().join('');
      return {
        content: isPalindrome
          ? `Yes. Stripped to letters and digits it reads **${cleaned}**, which is the same in both directions.`
          : `No. Stripped to letters and digits it reads **${cleaned}**, and reversed that is **${Array.from(
              cleaned
            )
              .reverse()
              .join('')}**.`,
        intent: 'offline:text',
      };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Explaining code the user pasted
// ---------------------------------------------------------------------------

const LANGUAGE_HINTS: Array<{ language: string; pattern: RegExp }> = [
  { language: 'python', pattern: /^\s*(def |import |from \w+ import|class \w+.*:|print\()/m },
  { language: 'typescript', pattern: /:\s*(string|number|boolean|unknown|any)\b|interface \w+|<\w+>|\bimport type\b/ },
  { language: 'javascript', pattern: /\b(const|let|var|function|=>|require\()\b/ },
  { language: 'sql', pattern: /\b(select|insert into|update .* set|create table)\b/i },
  { language: 'go', pattern: /\bfunc \w+\(|package \w+/ },
  { language: 'rust', pattern: /\bfn \w+\(|\blet mut\b|println!/ },
  { language: 'java', pattern: /\bpublic (static )?(void|class)\b/ },
  { language: 'bash', pattern: /^(#!\/bin\/|echo |sudo )/m },
];

function detectLanguage(code: string): string {
  for (const hint of LANGUAGE_HINTS) {
    if (hint.pattern.test(code)) return hint.language;
  }
  return 'text';
}

function describeSymbols(analysis: CodeAnalysis): string {
  if (analysis.symbols.length === 0) return '- No functions, classes, or types are declared.';
  return analysis.symbols
    .slice(0, 12)
    .map((symbol) => {
      const params = symbol.params.map((param) => `${param.name}${param.type ? `: ${param.type}` : ''}`).join(', ');
      const complexity = symbol.complexity > 10 ? `, cyclomatic complexity ${symbol.complexity}` : '';
      return `- \`${symbol.name}(${params})\` — ${symbol.kind}, line ${symbol.line}${complexity}`;
    })
    .join('\n');
}

function explainCode(code: string, requestedLanguage?: string): OfflineChatResult {
  const language = requestedLanguage && requestedLanguage !== 'text' ? requestedLanguage : detectLanguage(code);
  const lines = code.split(/\r?\n/);
  const nonEmpty = lines.filter((line) => line.trim()).length;
  const comments = lines.filter((line) => /^\s*(\/\/|#|\/\*|\*|--|<!--)/.test(line)).length;
  const longest = lines.reduce((max, line) => Math.max(max, line.length), 0);

  const structural: string[] = [
    `- **${nonEmpty}** non-blank lines (${lines.length} total)`,
    `- Detected language: **${language}**`,
    `- ${comments} comment line${comments === 1 ? '' : 's'}, ${((comments / Math.max(nonEmpty, 1)) * 100).toFixed(0)}% of the code`,
    `- Longest line: ${longest} characters`,
  ];

  const imports = lines.filter((line) => /^\s*(import|from|require\(|#include|use )/.test(line)).map((l) => l.trim());
  if (imports.length) {
    structural.push(`- ${imports.length} import/include statement${imports.length === 1 ? '' : 's'}`);
  }

  let analysisBlock = '';
  if (['typescript', 'javascript'].includes(language)) {
    try {
      const analysis = analyzeCode(code, language);
      const issues = analysis.issues.slice(0, 8);
      analysisBlock = [
        '## Structure',
        describeSymbols(analysis),
        '',
        '## Static checks',
        `- Total cyclomatic complexity: ${analysis.totalComplexity}`,
        `- Maintainability grade: **${analysis.maintainabilityGrade}**`,
        issues.length
          ? `- Findings:\n${issues.map((issue) => `  - line ${issue.line} (${issue.severity}): ${issue.message}`).join('\n')}`
          : '- The analyzer found no issues worth flagging.',
      ].join('\n');
    } catch {
      analysisBlock = '';
    }
  } else if (language === 'python') {
    const defs = lines.filter((line) => /^\s*(def |class )/.test(line)).map((line) => line.trim());
    analysisBlock = [
      '## Structure',
      defs.length
        ? defs
            .slice(0, 12)
            .map((line) => `- \`${line.replace(/:$/, '')}\``)
            .join('\n')
        : '- No `def` or `class` declarations found.',
    ].join('\n');
  }

  return {
    content: [
      `Here is a walk-through of the code you pasted. This is measured from the text itself — it is not a model summary, so it describes structure and static findings rather than intent it cannot verify.`,
      '',
      '## Shape',
      ...structural,
      '',
      analysisBlock || '## Structure\n- No symbol-level analysis is available for this language, so only the shape above is reported.',
      '',
      '## What this cannot tell you',
      'Static analysis cannot see runtime behaviour, your data, or why a product decision was made. For a question about what the code is *trying* to achieve, connect a model in Settings (the `free` provider needs no key).',
    ].join('\n'),
    intent: 'offline:code',
  };
}

function extractCodeBlock(prompt: string): { code: string; language?: string } | null {
  const fenced = prompt.match(/```([a-zA-Z0-9+#-]*)\r?\n([\s\S]{1,20000}?)```/);
  if (fenced) {
    const language = fenced[1].trim().toLowerCase() || undefined;
    return { code: fenced[2], language: language ? normalizeLanguageName(language) : undefined };
  }
  // Unfenced paste: several lines that look like code rather than prose.
  const lines = prompt.split(/\r?\n/);
  if (lines.length >= 3) {
    const codeLike = lines.filter((line) =>
      /[;{}=()]|\b(def|class|function|const|let|var|import|return|if|for|while)\b/.test(line)
    ).length;
    if (codeLike / lines.length > 0.5) return { code: prompt };
  }
  return null;
}

function normalizeLanguageName(value: string): string {
  const map: Record<string, string> = {
    ts: 'typescript',
    typescript: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    javascript: 'javascript',
    jsx: 'javascript',
    py: 'python',
    python: 'python',
    sh: 'bash',
    bash: 'bash',
    shell: 'bash',
  };
  return map[value] ?? value;
}

function tryCode(prompt: string, normalized: string): OfflineChatResult | null {
  const explicit = /\b(explain|walk through|walkthrough|describe|review|what does (this|the following) (code|snippet|function)|analyse|analyze)\b/.test(
    normalized
  );
  const block = extractCodeBlock(prompt);
  if (block && (explicit || block.code.trim().split(/\r?\n/).length >= 3)) {
    return explainCode(block.code, block.language);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Small talk and capability questions
// ---------------------------------------------------------------------------

function trySmallTalk(normalized: string): OfflineChatResult | null {
  if (/^(hi|hey|hello|yo|hiya|namaste|good (morning|afternoon|evening)|greetings)\b/.test(normalized)) {
    return {
      content: [
        "Hi. I'm the built-in assistant, running locally — no account, no key, and no request leaves your machine.",
        '',
        'I can answer exactly, not approximately: arithmetic, unit and temperature conversion, date and time, counting or reversing text, and a structural walk-through of code you paste. Ask away, or open **Settings → `free`** if you want a full language model for open-ended questions.',
      ].join('\n'),
      intent: 'offline:smalltalk',
    };
  }

  if (/^(thanks|thank you|thx|cheers|ty)\b/.test(normalized)) {
    return { content: 'Any time. If an answer was close but not quite right, tell me what was missing and I will say honestly whether I can answer it offline.', intent: 'offline:smalltalk' };
  }

  if (/^(bye|goodbye|see you|good night)\b/.test(normalized)) {
    return { content: 'Goodbye — your chat and workspace stay saved in this browser.', intent: 'offline:smalltalk' };
  }

  if (/\b(who are you|what are you|your name|are you (chatgpt|gpt|claude|gemini|an ai))\b/.test(normalized)) {
    return {
      content: [
        'I am Project AI’s built-in assistant. When no model is configured I answer from a small, deterministic responder that ships inside the app, so nothing leaves your device and nothing is billed.',
        '',
        'I am **not** a language model in this mode. I cannot compose essays, translate, or answer open-ended questions — I will tell you that rather than invent something. The coding engine next to me is separate and fully offline: it generates, fixes, tests, and audits code without a key.',
      ].join('\n'),
      intent: 'offline:identity',
    };
  }

  if (/\b(what can you do|what do you do|help|capabilities|how do i use|commands)\b/.test(normalized)) {
    return {
      content: [
        'With no model configured I can do these exactly:',
        '',
        '- **Arithmetic** — `(17 * 3 + 4) / 5`, `sqrt(144)`, `18% of 250`',
        '- **Conversions** — `12 km to miles`, `98.6 f to c`, `2 hours to minutes`, `1.5 gb to mb`',
        '- **Date and time** — `what time is it`, `what is the date`',
        '- **Text** — `how many words in "..."`, `reverse "hello"`, `uppercase "hi"`, palindrome checks',
        '- **Code** — paste a snippet (with or without a fence) and ask to explain it; TypeScript/JavaScript get symbol and complexity analysis',
        '',
        'For open-ended conversation — explanations, writing, planning, current topics — use the **Chat** tab with a model. The `free` option in Settings needs no key and no sign-up, and Ollama works entirely offline if you run it locally.',
        '',
        'Code tasks do not need any of this: generation, fixes, tests, audits, and reviews all run offline in the built-in engine.',
      ].join('\n'),
      intent: 'offline:help',
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Knowledge base: stable, verifiable explanations only
// ---------------------------------------------------------------------------

interface KnowledgeEntry {
  id: string;
  keywords: string[];
  title: string;
  body: string;
  /** Optional follow-up paragraph used when the user asks for more detail. */
  detail?: string;
}

const KNOWLEDGE: KnowledgeEntry[] = [
  {
    id: 'http',
    keywords: ['http', 'https', 'hypertext transfer protocol'],
    title: 'HTTP',
    body: 'HTTP is the request/response protocol browsers and servers use to exchange resources. A client opens a TCP (or QUIC) connection, sends a method (`GET`, `POST`, …), a path, headers and optionally a body, and the server returns a status code, headers, and a body. It is stateless: each request stands alone, which is why cookies and tokens exist to carry identity between them.',
    detail: 'HTTPS is HTTP carried over TLS: the same messages, but encrypted and authenticated, so a network in the middle cannot read or alter them. Methods are meant to be safe (`GET` changes nothing) or idempotent (`PUT`, `DELETE` can be retried), and status codes group into 1xx informational, 2xx success, 3xx redirection, 4xx client error, and 5xx server error.',
  },
  {
    id: 'dns',
    keywords: ['dns', 'domain name system'],
    title: 'DNS',
    body: 'DNS translates human names like `example.com` into IP addresses. Resolution walks down a hierarchy — root, then the top-level domain, then the authoritative server for the domain — with caching at every level so most lookups never reach the root. Records have types: `A`/`AAAA` for addresses, `CNAME` for aliases, `MX` for mail, `TXT` for arbitrary text such as domain verification.',
  },
  {
    id: 'tcp-udp',
    keywords: ['tcp', 'udp', 'transmission control protocol', 'user datagram protocol'],
    title: 'TCP vs UDP',
    body: 'TCP is a connection-oriented stream: it orders bytes, retransmits losses, and applies flow and congestion control, so it trades latency for reliability. UDP is a datagram protocol with no ordering or retransmission — applications add what they need. HTTP/1.1 and HTTP/2 ride on TCP; HTTP/3 uses QUIC over UDP and rebuilds reliability per stream.',
  },
  {
    id: 'rest',
    keywords: ['rest', 'restful', 'rest api'],
    title: 'REST',
    body: 'REST is a style for HTTP APIs built on resources identified by URLs and manipulated through standard methods. `GET /books/42` reads, `POST /books` creates, `PATCH /books/42` partially updates, `DELETE /books/42` removes. The style asks for stateless requests, a uniform interface, and representations (usually JSON) that can be cached. It is a set of constraints, not a specification — "RESTful" is a spectrum.',
  },
  {
    id: 'json',
    keywords: ['json', 'javascript object notation'],
    title: 'JSON',
    body: 'JSON is a text format for structured data: objects, arrays, strings, numbers, booleans, and `null`. It has no comments, no dates, no binary type, and no schema of its own — those are conventions layered on top (ISO-8601 strings, base64, JSON Schema). Keys are always strings and must be quoted.',
  },
  {
    id: 'git',
    keywords: ['git', 'version control', 'commit', 'branch'],
    title: 'Git',
    body: 'Git stores a snapshot of your whole tree at each commit, addressed by a hash of its content, with parent pointers forming history. A branch is just a movable pointer to a commit. Local changes move through the working tree, the index (staging area), and the commit — which is why `git add` exists separately from `git commit`.',
    detail: '`git pull` fetches and then merges (or rebases) the upstream branch; `git fetch` only updates your remote-tracking refs. A merge creates a commit with two parents and never rewrites history; a rebase replays your commits onto a new base and does. Never rebase a branch other people are building on.',
  },
  {
    id: 'recursion',
    keywords: ['recursion', 'recursive'],
    title: 'Recursion',
    body: 'A recursive function solves a problem by calling itself on a smaller input, with a base case that stops the descent. Every call adds a stack frame, so unbounded depth overflows the stack — languages with tail-call optimisation can reuse the frame, most (including JavaScript and Python) cannot. Anything recursive can be written iteratively with an explicit stack.',
  },
  {
    id: 'bigo',
    keywords: ['big o', 'big-o', 'time complexity', 'complexity', 'o(n)', 'o(1)', 'o(log n)'],
    title: 'Big-O notation',
    body: 'Big-O describes how an algorithm’s cost grows with input size, ignoring constants and lower-order terms. `O(1)` is constant, `O(log n)` halves the problem each step (binary search), `O(n)` scales linearly, `O(n log n)` is the bound for comparison sorting, `O(n²)` is the shape of nested loops over the same input. It says nothing about the actual speed on small inputs.',
  },
  {
    id: 'hashmap',
    keywords: ['hash map', 'hashmap', 'hash table', 'dictionary', 'map data structure'],
    title: 'Hash tables',
    body: 'A hash table maps keys to values by hashing each key to a bucket index, aiming for average `O(1)` lookup and insert. Collisions (two keys, one bucket) are resolved by chaining or open addressing. Worst case degrades to `O(n)` if hashing is poor or adversarial — which is why some libraries randomize the seed.',
  },
  {
    id: 'async-await',
    keywords: ['async await', 'async', 'promise', 'event loop', 'microtask'],
    title: 'Async and the event loop',
    body: 'JavaScript runs one function at a time on a single thread. `async` functions return a Promise and suspend at `await`, queueing a continuation instead of blocking. The event loop drains microtasks (promise callbacks) after each macrotask (timers, I/O), so `await` resumes before the next timer fires. `Promise.all` runs independent work concurrently and rejects on the first failure; `Promise.allSettled` waits for every result.',
  },
  {
    id: 'closures',
    keywords: ['closure', 'lexical scope'],
    title: 'Closures',
    body: 'A closure is a function together with the variables from the scope where it was created. Those variables stay alive as long as the function does, so a counter can hold private state in a local variable. The same mechanism makes a loop variable captured by reference behave unexpectedly unless you use `let` (per-iteration binding) or capture the value explicitly.',
  },
  {
    id: 'typescript',
    keywords: ['typescript', 'static typing'],
    title: 'TypeScript',
    body: 'TypeScript adds a structural static type system to JavaScript and erases it at build time — the type annotations are gone from the JavaScript that ships, so there is no runtime checking. It catches mistakes at compile time: wrong argument types, impossible states, unchecked `null`. Types flow in and out of JS, so `any` and casts are the escape hatches that can quietly turn the safety off.',
  },
  {
    id: 'sql-index',
    keywords: ['index', 'sql index', 'b-tree', 'database index'],
    title: 'Database indexes',
    body: 'An index is a separate structure (usually a B-tree) holding sorted key values with pointers to table rows, turning a full scan into a logarithmic lookup. The cost is write amplification and space: every insert, update, and delete maintains every index. A composite index on `(a, b)` serves queries on `a` or on `a, b`, but not on `b` alone — the leftmost-prefix rule.',
  },
  {
    id: 'acid',
    keywords: ['acid', 'transaction', 'isolation level'],
    title: 'ACID transactions',
    body: 'A transaction groups statements so they behave as one unit: **atomic** (all or nothing), **consistent** (constraints hold after it), **isolated** (concurrent transactions do not see each other’s uncommitted work), and **durable** (committed data survives a crash, usually via a write-ahead log). Isolation has levels — read uncommitted, read committed, repeatable read, serializable — trading concurrency for stronger guarantees.',
  },
  {
    id: 'cache',
    keywords: ['cache', 'caching', 'ttl', 'cache invalidation'],
    title: 'Caching',
    body: 'A cache keeps a copy of expensive results where a later request can reach it quickly. Effective caching needs an eviction policy (LRU is common), a time-to-live, and a story for staleness — invalidate on write, or recompute on a version bump. The two hard parts people quote are naming things and invalidation; the underlying problem is that the cache and the source of truth can disagree.',
  },
  {
    id: 'authentication',
    keywords: ['authentication', 'authorization', 'jwt', 'oauth', 'token', 'session'],
    title: 'Authentication vs authorization',
    body: 'Authentication proves *who* the caller is (password, passkey, OAuth login); authorization decides *what* they may do (roles, scopes, ownership). A JSON Web Token is a signed, base64url-encoded claim set — it is readable by anyone, so it must never hold secrets, and verification means checking the signature and the `exp` claim. Server-side sessions can be revoked instantly; a self-contained token usually cannot.',
  },
  {
    id: 'xss',
    keywords: ['xss', 'cross-site scripting', 'sql injection', 'injection', 'csrf'],
    title: 'Injection attacks',
    body: 'Injection happens when untrusted input is interpreted as code or syntax. In SQL that means string-concatenated queries — the fix is parameterized queries, not escaping. Cross-site scripting is the same idea in a browser: user text rendered as HTML runs as script, so escape on output (or render as text) and use a strict Content-Security-Policy. CSRF is the browser sending your cookies with a request you did not intend, defeated by same-site cookies and per-request tokens.',
  },
  {
    id: 'https-tls',
    keywords: ['tls', 'ssl', 'certificate', 'symmetric', 'public key', 'encryption'],
    title: 'TLS and encryption',
    body: 'TLS starts with an asymmetric handshake (certificate-based key exchange) to agree on a shared secret, then switches to fast symmetric encryption for the actual data. Asymmetric cryptography solves key distribution; symmetric solves bulk speed. A certificate binds a public key to a name and is trusted because a certificate authority signed it.',
  },
  {
    id: 'docker',
    keywords: ['docker', 'container', 'containerize'],
    title: 'Containers',
    body: 'A container is a process (or a group of them) isolated with Linux namespaces and cgroups, sharing the host kernel rather than emulating hardware. That makes it lighter than a virtual machine and the reason a container cannot run a different kernel. An image is the immutable filesystem plus metadata it starts from; a Dockerfile is the recipe, and layers are cached by content hash.',
  },
  {
    id: 'cicd',
    keywords: ['ci cd', 'ci/cd', 'continuous integration', 'continuous deployment', 'pipeline'],
    title: 'CI and CD',
    body: 'Continuous integration means every change is built and tested automatically on a shared branch. Continuous delivery keeps every passing build releasable; continuous deployment goes further and ships it. The value comes from a fast, trustworthy test suite — a slow or flaky pipeline gets bypassed, and then it protects nothing.',
  },
  {
    id: 'oop',
    keywords: ['oop', 'object oriented', 'polymorphism', 'inheritance', 'encapsulation', 'interface'],
    title: 'Object-oriented design',
    body: 'Encapsulation hides internals behind a narrow surface; inheritance reuses behaviour by specializing a type; polymorphism lets one call site work with many implementations. In practice composition (holding a collaborator) ages better than deep inheritance trees, which is why "favour composition over inheritance" is repeated so often. Interfaces describe capability without dictating storage.',
  },
  {
    id: 'functional',
    keywords: ['functional programming', 'pure function', 'immutability', 'immutable', 'side effect'],
    title: 'Functional programming',
    body: 'A pure function returns the same output for the same input and has no observable side effects, which makes it trivially testable and safe to cache or reorder. Immutability means updating a value produces a new one, so shared references cannot be mutated behind your back. Most production code is a blend: pure logic at the core, effects at the edges.',
  },
  {
    id: 'regex',
    keywords: ['regex', 'regexp', 'regular expression'],
    title: 'Regular expressions',
    body: 'A regular expression describes a pattern of characters. Anchors (`^`, `$`) pin position, character classes (`[a-z]`, `\\d`) match sets, quantifiers (`*`, `+`, `?`, `{2,4}`) control repetition, and groups capture. Be explicit about greediness (`.*?` for lazy), and remember that regex cannot parse nested structures like HTML or a full programming language — reach for a parser instead.',
  },
  {
    id: 'unicode',
    keywords: ['unicode', 'utf-8', 'utf8', 'encoding', 'emoji'],
    title: 'Unicode and UTF-8',
    body: 'Unicode assigns a code point to each character; UTF-8 is one encoding of those code points into bytes, using 1 byte for ASCII and up to 4 for others, which is why ASCII text stays byte-identical. A JavaScript string is a sequence of UTF-16 code units, so characters outside the basic plane take two units — `"👍".length` is 2, and `Array.from(str)` or the spread operator iterates by code point instead.',
  },
  {
    id: 'float',
    keywords: ['floating point', '0.1 + 0.2', 'precision', 'ieee 754'],
    title: 'Floating-point precision',
    body: '`0.1 + 0.2` is `0.30000000000000004` because binary floating point (IEEE 754 doubles) cannot represent most decimal fractions exactly — the same reason `1/3` has no finite decimal form. For money, store integer minor units (paise, cents) or a decimal type. Compare with a tolerance, not with `===`.',
  },
  {
    id: 'memory',
    keywords: ['garbage collection', 'memory leak', 'stack', 'heap memory'],
    title: 'Memory and garbage collection',
    body: 'The stack holds frames for active calls; the heap holds objects that outlive a frame. A garbage collector reclaims heap objects nothing references, so a "leak" in a managed language usually means an unintended reference — a growing array, a listener never removed, a cache with no eviction.',
  },
  {
    id: 'concurrency',
    keywords: ['concurrency', 'parallelism', 'thread', 'race condition', 'deadlock', 'mutex'],
    title: 'Concurrency',
    body: 'Concurrency is making progress on several tasks in overlapping time; parallelism is doing them at the same instant. Shared mutable state across threads needs a lock (mutex), and locks introduce deadlock when two threads each hold what the other needs. Immutable data, message passing, and consistent lock ordering are the usual ways out.',
  },
  {
    id: 'photosynthesis',
    keywords: ['photosynthesis', 'chlorophyll'],
    title: 'Photosynthesis',
    body: 'Plants, algae, and some bacteria convert light energy into chemical energy: 6 CO₂ + 6 H₂O + light → C₆H₁₂O₆ + 6 O₂. Chlorophyll in chloroplasts absorbs mostly red and blue light (reflecting green, hence the colour), driving the light reactions that make ATP and NADPH, which the Calvin cycle uses to fix CO₂ into sugar. Oxygen is a by-product of splitting water.',
  },
  {
    id: 'gravity',
    keywords: ['gravity', 'newton', 'general relativity'],
    title: 'Gravity',
    body: 'In Newton’s description every mass attracts every other with a force proportional to the product of the masses and inversely proportional to the square of the distance. Einstein’s general relativity recasts it as curvature of spacetime: mass and energy bend geometry, and objects follow the straightest available paths through it. Newton’s version is the low-speed, weak-field limit and is accurate enough for nearly all engineering.',
  },
  {
    id: 'evolution',
    keywords: ['evolution', 'natural selection', 'darwin'],
    title: 'Evolution by natural selection',
    body: 'Populations vary, some of that variation is heritable, and individuals with variants that improve survival or reproduction leave more offspring — so those variants spread. Selection acts on existing variation; mutation, recombination, and migration supply it. It has no goal and no foresight, and "fittest" means locally best-reproducing, not strongest.',
  },
  {
    id: 'climate',
    keywords: ['greenhouse effect', 'climate change', 'carbon dioxide'],
    title: 'The greenhouse effect',
    body: 'Sunlight reaches the surface mostly as visible light; the surface re-emits it as infrared. Greenhouse gases (CO₂, methane, water vapour) absorb part of that infrared and re-radiate it in all directions, including back down, warming the surface. Without any greenhouse effect Earth would average well below freezing; adding CO₂ shifts the balance further.',
  },
  {
    id: 'vaccines',
    keywords: ['vaccine', 'vaccination', 'immunity', 'antibody'],
    title: 'Vaccines',
    body: 'A vaccine presents the immune system with a harmless version or component of a pathogen (inactivated, weakened, a protein, or an mRNA instruction), so it builds antibodies and memory cells without the disease. On later exposure the response is faster and stronger. Herd immunity reduces transmission enough to protect people who cannot be vaccinated.',
  },
  {
    id: 'electricity',
    keywords: ['electricity', 'voltage', 'current', 'resistance', 'ohm'],
    title: 'Voltage, current, resistance',
    body: 'Voltage is potential difference (joules per coulomb), current is charge flow (coulombs per second, amperes), and resistance opposes flow. Ohm’s law ties them: V = IR. Power is P = VI, so the same power can arrive at high voltage and low current — which is why transmission lines step voltage up, cutting resistive losses (I²R).',
  },
  {
    id: 'solar',
    keywords: ['solar panel', 'photovoltaic', 'solar cell'],
    title: 'Solar panels',
    body: 'A photovoltaic cell is a semiconductor junction: absorbed photons free electrons, and the built-in electric field sweeps them into a current. Panels are rated in watts at standard test conditions, and real output falls with heat, shade, dust, and angle. An inverter converts the DC to grid-compatible AC; batteries store DC and add round-trip losses.',
  },
  {
    id: 'entropy',
    keywords: ['entropy', 'second law', 'thermodynamics'],
    title: 'Entropy and the second law',
    body: 'The second law says the total entropy of an isolated system never decreases: energy spreads out, and work can be extracted only while there is a difference to exploit. Entropy is often described as disorder, but it is more precisely the number of microscopic arrangements consistent with what we observe. Local order (a fridge, a cell, a city) is paid for by exporting more disorder elsewhere.',
  },
  {
    id: 'relativity',
    keywords: ['special relativity', 'relativity', 'speed of light'],
    title: 'Special relativity',
    body: 'The speed of light in vacuum is the same for every inertial observer, and physics is the same in every inertial frame. Those two postulates force time dilation, length contraction, and the relativity of simultaneity. Mass and energy are equivalent, E = mc². At everyday speeds the effects are tiny; near light speed they dominate.',
  },
  {
    id: 'inflation',
    keywords: ['inflation', 'interest rate', 'compound interest'],
    title: 'Inflation and compound interest',
    body: 'Inflation is a sustained rise in the general price level, so the same money buys less over time; central banks raise interest rates to cool demand when it runs high. Compound interest is the opposite force for savings: interest that earns interest. The rule of 72 estimates doubling time as 72 ÷ annual percentage rate.',
    detail: '₹10,000 at 8% compounded annually grows to about ₹21,589 in ten years, and monthly compounding at the same nominal rate adds a little more. The gap between an investment’s return and inflation is the real return; that is the number that matters for purchasing power.',
  },
  {
    id: 'sleep',
    keywords: ['sleep', 'rem sleep', 'circadian'],
    title: 'Sleep',
    body: 'Sleep cycles through non-REM stages (light, then deep slow-wave) and REM roughly every 90 minutes. Deep sleep dominates early in the night and supports physical restoration; REM clusters toward morning and is linked to memory consolidation and dreaming. Consistency of schedule and light exposure anchor the circadian rhythm more reliably than any single habit.',
  },
  {
    id: 'nutrition',
    keywords: ['protein', 'calorie', 'nutrition', 'macros', 'vitamin'],
    title: 'Calories and macronutrients',
    body: 'A calorie (kilocalorie on food labels) is a unit of energy. Protein and carbohydrate supply about 4 kcal per gram, fat about 9. Protein provides amino acids for tissue repair, carbohydrate is the fastest fuel for hard effort, and fat supports hormones and vitamin absorption. Body mass changes track the energy balance over weeks, not the balance of any single day.',
  },
  {
    id: 'first-aid',
    keywords: ['first aid', 'cpr', 'burn', 'bleeding'],
    title: 'Basic first aid',
    body: 'For bleeding, apply firm direct pressure with a clean cloth and keep it there. For a minor burn, cool under running water for about 20 minutes and do not apply ice or butter. For an unresponsive person who is not breathing normally, call emergency services and start chest compressions (about 100–120 per minute, hard and deep) if you are trained. This is general information, not a substitute for professional care.',
  },
  {
    id: 'writing',
    keywords: ['write an email', 'email format', 'cover letter', 'essay structure', 'write a letter'],
    title: 'Structuring written communication',
    body: 'Lead with the ask or the point, then the context that supports it, then the specific next step and deadline. Short paragraphs and a clear subject line do more for response rates than polish. For a cover letter: one line on the role, one paragraph of concrete evidence, one line on why this organisation, one line requesting the conversation.',
  },
];

function matchKnowledge(normalized: string): KnowledgeEntry | undefined {
  let best: { entry: KnowledgeEntry; length: number } | undefined;
  for (const entry of KNOWLEDGE) {
    for (const keyword of entry.keywords) {
      if (!mentions(normalized, keyword)) continue;
      if (!best || keyword.length > best.length) best = { entry, length: keyword.length };
    }
  }
  return best?.entry;
}

const WANTS_DETAIL = /\b(more|detail|details|explain further|go on|continue|elaborate|example|why)\b/;

function answerKnowledge(entry: KnowledgeEntry, wantsDetail: boolean): OfflineChatResult {
  // The intent carries the knowledge id so a later "tell me more" can find it.
  const parts = [`## ${entry.title}`, '', entry.body];
  if (entry.detail && wantsDetail) parts.push('', entry.detail);
  parts.push(
    '',
    `_Answered from the built-in reference that ships with the app — no model, no network. For a deeper or more specific answer, the \`free\` provider in Settings needs no key._`
  );
  return { content: parts.join('\n'), intent: `offline:knowledge:${entry.id}` };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function capabilitiesMessage(reason: string): OfflineChatResult {
  return {
    content: [
      reason,
      '',
      'What I can do right now, exactly and offline:',
      '',
      '- **Arithmetic** — `(17 * 3 + 4) / 5`, `sqrt(144)`, `18% of 250`',
      '- **Conversions** — `12 km to miles`, `98.6 f to c`, `2 hours to minutes`',
      '- **Date and time** — `what time is it`',
      '- **Text** — `how many words in "..."`, `reverse "hello"`',
      '- **Code** — paste a snippet and ask me to explain it',
      '- **Reference explanations** — HTTP, DNS, Git, Big-O, closures, TLS, containers, and around thirty other stable topics',
      '',
      'For open-ended conversation, pick one of these in **Settings**:',
      '',
      '- **`free` — no key, no sign-up.** A shared public endpoint answers general questions. Best-effort and rate-limited, so it may occasionally be busy.',
      '- **Ollama** — fully offline once a model is pulled, needs no key either.',
      '',
      'Code tasks are unaffected: generation, fixes, tests, audits, and reviews run offline in the built-in engine with no key at all.',
    ].join('\n'),
    intent: 'offline:capabilities',
  };
}

/**
 * Answers a chat turn without a model. Pure and synchronous apart from the
 * analyzer, which is CPU-bound and local.
 */
export function answerOffline(request: { prompt: string; history?: ConversationTurn[] }): OfflineChatResult {
  const prompt = (request.prompt ?? '').slice(0, PROMPT_LIMIT);
  const normalized = normalize(prompt);
  if (!normalized) return capabilitiesMessage('I did not receive any text to answer.');

  // Follow-ups like "tell me more" inherit the topic of the previous user turn.
  const wantsDetail = WANTS_DETAIL.test(normalized);
  const isFollowUp = normalized.split(' ').length <= 6 && wantsDetail;
  if (isFollowUp) {
    const previousUser = [...(request.history ?? [])].reverse().find((turn) => turn.role === 'user');
    const previousTopic = previousUser ? matchKnowledge(normalize(previousUser.content)) : undefined;
    if (previousTopic) return answerKnowledge(previousTopic, true);
  }

  const direct =
    tryDateTime(prompt) ??
    trySmallTalk(normalized) ??
    tryTextUtility(prompt) ??
    tryMath(prompt) ??
    tryConversion(prompt) ??
    tryCode(prompt, normalized);
  if (direct) return direct;

  const entry = matchKnowledge(normalized);
  if (entry) return answerKnowledge(entry, wantsDetail);

  // A coding question with no code attached: the built-in engine can help, but
  // only through the Code tab where it produces files.
  const writingRequest = /\b(poem|story|essay|email|letter|song|joke|haiku|blog|summary|summarise|summarize|translate)\b/.test(
    normalized
  );
  if (
    !writingRequest &&
    /\b(how (do|can) i|write|implement|code|function|bug|error|debug|refactor|test)\b/.test(normalized)
  ) {
    return {
      content: [
        'I can help with that, but not by inventing code here — chat has no model attached right now.',
        '',
        'Two ways forward, both free:',
        '',
        '1. **Switch the composer to a code task** (Generate, Fix, Refactor, Tests, Audit). The built-in engine runs offline and writes real files into the workspace.',
        '2. **Paste the code into chat** — I will give you a measured structural walk-through: symbols, complexity, and static findings.',
        '',
        'If you want a conversational answer instead, set **Settings → `free`** (no key needed).',
      ].join('\n'),
      intent: 'offline:coding-question',
    };
  }

  return capabilitiesMessage(
    `I cannot answer that one. With no model configured I only answer from a small built-in responder, and this question needs an actual language model — I will not guess at facts, dates, prices, people, or opinions and present them as an answer.`
  );
}
