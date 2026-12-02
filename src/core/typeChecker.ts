import ts from 'typescript';
import type { DiagnosticIssue } from './analyzer.js';

export interface VirtualSourceFile {
  filename: string;
  language: string;
  content: string;
}

interface NodeFsLike {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: string): string;
}

function getNodeFs(): NodeFsLike | null {
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
    if (proc && typeof proc.getBuiltinModule === 'function') {
      const mod = proc.getBuiltinModule('node:fs') as NodeFsLike | undefined;
      if (mod && typeof mod.existsSync === 'function' && typeof mod.readFileSync === 'function') {
        return mod;
      }
    }
  } catch {
    // Browser environment — no filesystem access.
  }
  return null;
}

function extname(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

function basename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

function dirname(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx === -1) return '.';
  if (idx === 0) return '/';
  return normalized.slice(0, idx);
}

function joinPath(dir: string, file: string): string {
  if (!dir || dir === '.') return file;
  return `${dir.replace(/\/+$/, '')}/${file.replace(/^\/+/, '')}`;
}

const NODE_AMBIENT_SHIM = `
declare var process: { env: Record<string, string | undefined>; exit(code?: number): never; argv: string[] };
declare var Buffer: { from(input: unknown, enc?: string): { toString(enc?: string): string; length: number } };
declare var require: (id: string) => any;
`;

/**
 * Minimal ES2022 + DOM ambient declarations used in browser builds where
 * Node's filesystem (and `node_modules/typescript/lib/*.d.ts`) is unavailable.
 */
const BROWSER_LIB_SHIM = `
interface Boolean {}
interface Function { apply(this: Function, thisArg: any, argArray?: any): any; call(this: Function, thisArg: any, ...argArray: any[]): any; bind(this: Function, thisArg: any, ...argArray: any[]): any; name: string; length: number; }
interface CallableFunction extends Function {}
interface NewableFunction extends Function {}
interface IArguments { [index: number]: any; length: number; callee: Function; }
interface Number { toFixed(fractionDigits?: number): string; toString(radix?: number): string; valueOf(): number; }
interface Object { constructor: Function; toString(): string; valueOf(): Object; hasOwnProperty(v: PropertyKey): boolean; }
interface RegExp { exec(string: string): RegExpExecArray | null; test(string: string): boolean; source: string; flags: string; lastIndex: number; }
interface RegExpMatchArray extends Array<string> { index?: number; input?: string; groups?: Record<string, string>; }
interface RegExpExecArray extends Array<string> { index: number; input: string; groups?: Record<string, string>; }
interface String {
  readonly length: number;
  charAt(pos: number): string;
  charCodeAt(index: number): number;
  concat(...strings: string[]): string;
  indexOf(searchString: string, position?: number): number;
  lastIndexOf(searchString: string, position?: number): number;
  match(regexp: string | RegExp): RegExpMatchArray | null;
  replace(searchValue: string | RegExp, replaceValue: string | ((substring: string, ...args: any[]) => string)): string;
  replaceAll(searchValue: string | RegExp, replaceValue: string | ((substring: string, ...args: any[]) => string)): string;
  search(regexp: string | RegExp): number;
  slice(start?: number, end?: number): string;
  split(separator: string | RegExp, limit?: number): string[];
  substring(start: number, end?: number): string;
  toLowerCase(): string;
  toUpperCase(): string;
  trim(): string;
  trimStart(): string;
  trimEnd(): string;
  padStart(maxLength: number, fillString?: string): string;
  padEnd(maxLength: number, fillString?: string): string;
  repeat(count: number): string;
  startsWith(searchString: string, position?: number): boolean;
  endsWith(searchString: string, endPosition?: number): boolean;
  includes(searchString: string, position?: number): boolean;
  [index: number]: string;
  [Symbol.iterator](): IterableIterator<string>;
}
interface Array<T> {
  length: number;
  push(...items: T[]): number;
  pop(): T | undefined;
  shift(): T | undefined;
  unshift(...items: T[]): number;
  concat(...items: (T | ConcatArray<T>)[]): T[];
  join(separator?: string): string;
  reverse(): T[];
  slice(start?: number, end?: number): T[];
  sort(compareFn?: (a: T, b: T) => number): this;
  splice(start: number, deleteCount?: number, ...items: T[]): T[];
  indexOf(searchElement: T, fromIndex?: number): number;
  lastIndexOf(searchElement: T, fromIndex?: number): number;
  every(predicate: (value: T, index: number, array: T[]) => unknown): boolean;
  some(predicate: (value: T, index: number, array: T[]) => unknown): boolean;
  forEach(callbackfn: (value: T, index: number, array: T[]) => void): void;
  map<U>(callbackfn: (value: T, index: number, array: T[]) => U): U[];
  filter<S extends T>(predicate: (value: T, index: number, array: T[]) => value is S): S[];
  filter(predicate: (value: T, index: number, array: T[]) => unknown): T[];
  reduce(callbackfn: (previousValue: T, currentValue: T, currentIndex: number, array: T[]) => T): T;
  reduce<U>(callbackfn: (previousValue: U, currentValue: T, currentIndex: number, array: T[]) => U, initialValue: U): U;
  find<S extends T>(predicate: (value: T, index: number, obj: T[]) => value is S): S | undefined;
  find(predicate: (value: T, index: number, obj: T[]) => unknown): T | undefined;
  findIndex(predicate: (value: T, index: number, obj: T[]) => unknown): number;
  fill(value: T, start?: number, end?: number): this;
  includes(searchElement: T, fromIndex?: number): boolean;
  flat<D extends number = 1>(depth?: D): any[];
  flatMap<U>(callback: (value: T, index: number, array: T[]) => U | ReadonlyArray<U>): U[];
  entries(): IterableIterator<[number, T]>;
  keys(): IterableIterator<number>;
  values(): IterableIterator<T>;
  [n: number]: T;
  [Symbol.iterator](): IterableIterator<T>;
}
interface ReadonlyArray<T> {
  readonly length: number;
  readonly [n: number]: T;
  includes(searchElement: T, fromIndex?: number): boolean;
  indexOf(searchElement: T, fromIndex?: number): number;
  join(separator?: string): string;
  slice(start?: number, end?: number): T[];
  map<U>(callbackfn: (value: T, index: number, array: readonly T[]) => U): U[];
  filter(predicate: (value: T, index: number, array: readonly T[]) => unknown): T[];
  forEach(callbackfn: (value: T, index: number, array: readonly T[]) => void): void;
  some(predicate: (value: T, index: number, array: readonly T[]) => unknown): boolean;
  every(predicate: (value: T, index: number, array: readonly T[]) => unknown): boolean;
  reduce<U>(callbackfn: (previousValue: U, currentValue: T, currentIndex: number, array: readonly T[]) => U, initialValue: U): U;
  find(predicate: (value: T, index: number, obj: readonly T[]) => unknown): T | undefined;
  [Symbol.iterator](): IterableIterator<T>;
}
interface ConcatArray<T> { readonly length: number; readonly [n: number]: T; slice(start?: number, end?: number): T[]; }
interface TemplateStringsArray extends ReadonlyArray<string> { readonly raw: readonly string[]; }
type PropertyKey = string | number | symbol;
interface Symbol { readonly description?: string; toString(): string; valueOf(): symbol; }
interface SymbolConstructor { readonly iterator: unique symbol; readonly asyncIterator: unique symbol; (description?: string | number): symbol; for(key: string): symbol; }
declare var Symbol: SymbolConstructor;
interface IteratorYieldResult<TYield> { done?: false; value: TYield; }
interface IteratorReturnResult<TReturn> { done: true; value: TReturn; }
type IteratorResult<T, TReturn = any> = IteratorYieldResult<T> | IteratorReturnResult<TReturn>;
interface Iterator<T, TReturn = any, TNext = undefined> { next(...args: [] | [TNext]): IteratorResult<T, TReturn>; }
interface Iterable<T> { [Symbol.iterator](): Iterator<T>; }
interface IterableIterator<T> extends Iterator<T> { [Symbol.iterator](): IterableIterator<T>; }
interface AsyncIterator<T> { next(): Promise<IteratorResult<T>>; }
interface AsyncIterable<T> { [Symbol.asyncIterator](): AsyncIterator<T>; }
interface PromiseLike<T> { then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): PromiseLike<TResult1 | TResult2>; }
interface Promise<T> {
  then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2>;
  catch<TResult = never>(onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult>;
  finally(onfinally?: (() => void) | null): Promise<T>;
}
interface PromiseConstructor {
  new <T>(executor: (resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: any) => void) => void): Promise<T>;
  all<T>(values: Iterable<T | PromiseLike<T>>): Promise<Awaited<T>[]>;
  race<T>(values: Iterable<T | PromiseLike<T>>): Promise<Awaited<T>>;
  resolve(): Promise<void>;
  resolve<T>(value: T | PromiseLike<T>): Promise<Awaited<T>>;
  reject<T = never>(reason?: any): Promise<T>;
}
declare var Promise: PromiseConstructor;
type Awaited<T> = T extends null | undefined ? T : T extends object & { then(onfulfilled: infer F, ...args: infer _): any } ? F extends ((value: infer V, ...args: infer _) => any) ? Awaited<V> : never : T;
interface Map<K, V> { clear(): void; delete(key: K): boolean; forEach(callbackfn: (value: V, key: K, map: Map<K, V>) => void): void; get(key: K): V | undefined; has(key: K): boolean; set(key: K, value: V): this; readonly size: number; entries(): IterableIterator<[K, V]>; keys(): IterableIterator<K>; values(): IterableIterator<V>; [Symbol.iterator](): IterableIterator<[K, V]>; }
interface MapConstructor { new <K = any, V = any>(entries?: readonly (readonly [K, V])[] | null): Map<K, V>; }
declare var Map: MapConstructor;
interface Set<T> { add(value: T): this; clear(): void; delete(value: T): boolean; forEach(callbackfn: (value: T, value2: T, set: Set<T>) => void): void; has(value: T): boolean; readonly size: number; entries(): IterableIterator<[T, T]>; keys(): IterableIterator<T>; values(): IterableIterator<T>; [Symbol.iterator](): IterableIterator<T>; }
interface SetConstructor { new <T = any>(values?: readonly T[] | null): Set<T>; }
declare var Set: SetConstructor;
interface Error { name: string; message: string; stack?: string; }
interface ErrorConstructor { new (message?: string): Error; (message?: string): Error; }
declare var Error: ErrorConstructor;
declare var TypeError: ErrorConstructor;
declare var RangeError: ErrorConstructor;
declare var SyntaxError: ErrorConstructor;
interface Date { toISOString(): string; getTime(): number; toLocaleTimeString(...args: any[]): string; toLocaleDateString(...args: any[]): string; }
interface DateConstructor { new (...args: any[]): Date; now(): number; parse(s: string): number; }
declare var Date: DateConstructor;
interface Math { abs(x: number): number; ceil(x: number): number; floor(x: number): number; max(...values: number[]): number; min(...values: number[]): number; pow(x: number, y: number): number; random(): number; round(x: number): number; sqrt(x: number): number; trunc(x: number): number; readonly PI: number; }
declare var Math: Math;
interface JSON { parse(text: string, reviver?: (this: any, key: string, value: any) => any): any; stringify(value: any, replacer?: any, space?: string | number): string; }
declare var JSON: JSON;
interface ObjectConstructor { keys(o: object): string[]; values<T>(o: { [s: string]: T } | ArrayLike<T>): T[]; entries<T>(o: { [s: string]: T } | ArrayLike<T>): [string, T][]; assign<T extends {}, U>(target: T, source: U): T & U; assign(target: object, ...sources: any[]): any; freeze<T>(f: T): Readonly<T>; is(value1: any, value2: any): boolean; fromEntries<T = any>(entries: Iterable<readonly [PropertyKey, T]>): { [k: string]: T }; }
declare var Object: ObjectConstructor;
interface ArrayConstructor { isArray(arg: any): arg is any[]; from<T>(arrayLike: ArrayLike<T> | Iterable<T>): T[]; from<T, U>(arrayLike: ArrayLike<T> | Iterable<T>, mapfn: (v: T, k: number) => U): U[]; }
declare var Array: ArrayConstructor;
interface StringConstructor { (value?: any): string; fromCharCode(...codes: number[]): string; }
declare var String: StringConstructor;
interface NumberConstructor { (value?: any): number; isFinite(number: unknown): boolean; isInteger(number: unknown): boolean; isNaN(number: unknown): boolean; parseFloat(string: string): number; parseInt(string: string, radix?: number): number; readonly MAX_SAFE_INTEGER: number; readonly MIN_SAFE_INTEGER: number; }
declare var Number: NumberConstructor;
interface BooleanConstructor { <T>(value?: T): boolean; }
declare var Boolean: BooleanConstructor;
interface RegExpConstructor { new (pattern: RegExp | string, flags?: string): RegExp; }
declare var RegExp: RegExpConstructor;
interface ArrayLike<T> { readonly length: number; readonly [n: number]: T; }
type Partial<T> = { [P in keyof T]?: T[P] };
type Required<T> = { [P in keyof T]-?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };
type Exclude<T, U> = T extends U ? never : T;
type Extract<T, U> = T extends U ? T : never;
type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>;
type NonNullable<T> = T & {};
type Parameters<T extends (...args: any) => any> = T extends (...args: infer P) => any ? P : never;
type ReturnType<T extends (...args: any) => any> = T extends (...args: any) => infer R ? R : any;
interface Console { log(...data: any[]): void; error(...data: any[]): void; warn(...data: any[]): void; info(...data: any[]): void; }
declare var console: Console;
declare function setTimeout(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): any;
declare function clearTimeout(id?: any): void;
declare function setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): any;
declare function clearInterval(id?: any): void;
declare function fetch(input: string | URL | Request, init?: Record<string, any>): Promise<Response>;
interface Response { readonly ok: boolean; readonly status: number; readonly statusText: string; json(): Promise<any>; text(): Promise<string>; readonly headers: any; }
interface Request { readonly url: string; readonly method: string; }
interface URL { href: string; protocol: string; host: string; hostname: string; port: string; pathname: string; search: string; hash: string; readonly searchParams: URLSearchParams; toString(): string; }
interface URLConstructor { new (url: string | URL, base?: string | URL): URL; createObjectURL(obj: any): string; revokeObjectURL(url: string): void; }
declare var URL: URLConstructor;
interface URLSearchParams { get(name: string): string | null; set(name: string, value: string): void; has(name: string): boolean; append(name: string, value: string): void; toString(): string; }
declare var URLSearchParams: { new (init?: any): URLSearchParams };
declare function encodeURIComponent(uriComponent: string | number | boolean): string;
declare function decodeURIComponent(encodedURIComponent: string): string;
declare function isNaN(number: number): boolean;
declare function isFinite(number: number): boolean;
declare function parseInt(string: string, radix?: number): number;
declare function parseFloat(string: string): number;
declare var crypto: { randomUUID(): string; [key: string]: any };
declare var performance: { now(): number };
declare var window: Record<string, any>;
declare var document: Record<string, any>;
declare var navigator: Record<string, any>;
declare var localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; clear(): void };
`;

const libSourceCache = new Map<string, ts.SourceFile>();
let cachedLibDir: string | null = null;

function getLibDir(options: ts.CompilerOptions): string {
  if (!cachedLibDir) {
    cachedLibDir = dirname(ts.getDefaultLibFilePath(options));
  }
  return cachedLibDir;
}

function getLibSourceFile(
  fileName: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  libDir: string
): ts.SourceFile | undefined {
  const base = basename(fileName);
  if (!base.startsWith('lib.') || !base.endsWith('.d.ts')) return undefined;
  const fs = getNodeFs();
  if (fs && libDir) {
    const fullPath = joinPath(libDir, base);
    const cached = libSourceCache.get(fullPath);
    if (cached) return cached;
    if (fs.existsSync(fullPath)) {
      const text = fs.readFileSync(fullPath, 'utf8');
      const sf = ts.createSourceFile(fullPath, text, languageVersion);
      libSourceCache.set(fullPath, sf);
      return sf;
    }
  }
  // Browser fallback: serve cached in-memory standard library declarations.
  const fallbackKey = `__browser_${base}`;
  const cachedFallback = libSourceCache.get(fallbackKey);
  if (cachedFallback) return cachedFallback;
  const sf = ts.createSourceFile(
    base,
    base === 'lib.es2022.full.d.ts' ? BROWSER_LIB_SHIM : '',
    languageVersion
  );
  libSourceCache.set(fallbackKey, sf);
  return sf;
}

export function checkTypeScriptSemantics(
  inputFiles: VirtualSourceFile[],
  targetFilename?: string
): DiagnosticIssue[] {
  const tsFiles = inputFiles.filter((f) =>
    ['typescript', 'ts', 'tsx'].includes(f.language.toLowerCase())
  );
  if (tsFiles.length === 0) return [];

  const virtualRoot = '/virtual';
  const fileMap = new Map<string, string>();
  const rootNames: string[] = [`${virtualRoot}/__node_globals.d.ts`];
  fileMap.set(`${virtualRoot}/__node_globals.d.ts`, NODE_AMBIENT_SHIM);

  for (const f of tsFiles) {
    const cleanName = f.filename.replace(/^\/+/, '');
    const ext = extname(cleanName) || (f.language === 'tsx' ? '.tsx' : '.ts');
    const normalized = extname(cleanName) ? cleanName : `${cleanName}${ext}`;
    const fullVirtualPath = `${virtualRoot}/${normalized}`;
    fileMap.set(fullVirtualPath, f.content);
    rootNames.push(fullVirtualPath);
  }

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: false,
    noImplicitAny: false,
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    types: [],
    typeRoots: [],
    lib: ['lib.es2022.full.d.ts', 'lib.dom.d.ts'],
  };

  let libDir = '';
  try {
    libDir = getLibDir(options);
  } catch {
    libDir = '';
  }

  const fs = getNodeFs();

  const host: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      if (fileName === `${virtualRoot}/__node_globals.d.ts`) {
        const cachedNode = libSourceCache.get(fileName);
        if (cachedNode) return cachedNode;
        const sf = ts.createSourceFile(fileName, NODE_AMBIENT_SHIM, languageVersion);
        libSourceCache.set(fileName, sf);
        return sf;
      }
      const code = fileMap.get(fileName);
      if (code !== undefined) {
        return ts.createSourceFile(fileName, code, languageVersion);
      }
      return getLibSourceFile(fileName, languageVersion, libDir);
    },
    getDefaultLibFileName: () => 'lib.es2022.full.d.ts',
    writeFile: () => {},
    getCurrentDirectory: () => virtualRoot,
    getDirectories: () => [],
    fileExists: (fileName) => {
      if (fileMap.has(fileName)) return true;
      const base = basename(fileName);
      if (!base.startsWith('lib.')) return false;
      if (fs && libDir) return fs.existsSync(joinPath(libDir, base));
      return base === 'lib.es2022.full.d.ts' || base === 'lib.dom.d.ts';
    },
    readFile: (fileName) => {
      const code = fileMap.get(fileName);
      if (code !== undefined) return code;
      const base = basename(fileName);
      if (!base.startsWith('lib.')) return undefined;
      if (fs && libDir) {
        const fullPath = joinPath(libDir, base);
        return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : undefined;
      }
      return base === 'lib.es2022.full.d.ts' ? BROWSER_LIB_SHIM : '';
    },
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };

  try {
    const program = ts.createProgram(rootNames, options, host);
    const allDiags = [
      ...program.getSyntacticDiagnostics(),
      ...program.getSemanticDiagnostics(),
    ];

    const targetPath = targetFilename
      ? `${virtualRoot}/${targetFilename.replace(/^\/+/, '')}`
      : null;

    const issues: DiagnosticIssue[] = [];
    for (const diag of allDiags) {
      if (!diag.file || !fileMap.has(diag.file.fileName)) continue;
      if (diag.file.fileName.endsWith('__node_globals.d.ts')) continue;
      if (targetPath && diag.file.fileName !== targetPath) continue;

      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      // Ignore external npm/node module resolution errors
      if (diag.code === 2307 || diag.code === 2792) {
        const modMatch = msg.match(/Cannot find module '([^']+)'/);
        if (modMatch && !modMatch[1].startsWith('.')) {
          continue;
        }
      }
      // Ignore standalone React/JSX namespace noise when React types aren't installed in virtual root
      if (
        diag.code === 2875 ||
        diag.code === 7026 ||
        (diag.code === 2304 && /\b(React|JSX)\b/.test(msg)) ||
        (diag.code === 2503 && /\bReact\b/.test(msg))
      ) {
        continue;
      }

      const pos = diag.file.getLineAndCharacterOfPosition(diag.start ?? 0);
      const line = pos.line + 1;
      issues.push({
        id: `ts-${diag.code}-${line}-${pos.character}`,
        line,
        severity: diag.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
        rule: `ts-${diag.code}`,
        message: msg,
        fixable: false,
      });
    }

    // Keep syntactic (error) diagnostics ahead of less actionable warnings, then
    // cap the list so analysis payloads stay small.
    const ranked = issues.sort((a, b) => {
      const rank = (issue: DiagnosticIssue) => (issue.severity === 'error' ? 0 : 1);
      return rank(a) - rank(b) || a.line - b.line;
    });
    return ranked.slice(0, 25);
  } catch {
    return [];
  }
}
