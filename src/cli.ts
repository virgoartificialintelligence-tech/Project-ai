import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { runCodeOnlyAI } from './core/index.js';
import type { CommunicationStyle, ProviderType, StrictnessMode, TaskMode } from './core/types.js';

interface CliOptions {
  mode?: TaskMode;
  strictness: StrictnessMode;
  communicationStyle: CommunicationStyle;
  language: string;
  provider: ProviderType;
  filePath?: string;
  write: boolean;
  prompt: string;
}

function parseArgs(argv: string[]): CliOptions {
  const args = argv.slice(2);
  let mode: TaskMode | undefined;
  let strictness: StrictnessMode = 'pure';
  let communicationStyle: CommunicationStyle = 'strict';
  let language = 'auto';
  let provider: ProviderType = 'local';
  let filePath: string | undefined;
  let write = false;
  const promptParts: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--mode' && args[i + 1]) mode = args[++i] as TaskMode;
    else if (a === '--strictness' && args[i + 1]) strictness = args[++i] as StrictnessMode;
    else if (a === '--style' && args[i + 1]) communicationStyle = args[++i] as CommunicationStyle;
    else if (a === '--lang' && args[i + 1]) language = args[++i];
    else if (a === '--provider' && args[i + 1]) provider = args[++i] as ProviderType;
    else if (a === '--file' && args[i + 1]) filePath = args[++i];
    else if (a === '--write') write = true;
    else promptParts.push(a);
  }

  return {
    mode,
    strictness,
    communicationStyle,
    language,
    provider,
    filePath,
    write,
    prompt: promptParts.join(' ').trim(),
  };
}

async function executePrompt(prompt: string, opts: Omit<CliOptions, 'prompt'>): Promise<boolean> {
  let activeCode: string | undefined;
  let activeFilename: string | undefined;

  if (opts.filePath) {
    const resolved = path.resolve(opts.filePath);
    activeCode = fs.readFileSync(resolved, 'utf8');
    activeFilename = path.basename(resolved);
  }

  const res = await runCodeOnlyAI({
    prompt,
    mode: opts.mode,
    strictness: opts.strictness,
    communicationStyle: opts.communicationStyle,
    language: opts.language,
    provider: opts.provider,
    activeCode,
    activeFilename,
  });

  if (!res.allowed) {
    console.error(res.rawCode);
    return false;
  }

  if (opts.communicationStyle === 'pair' && res.communication) {
    console.error(`[Pair] ${res.communication.message}`);
  }

  if (opts.write && opts.filePath && res.files[0]) {
    fs.writeFileSync(path.resolve(opts.filePath), res.files[0].content, 'utf8');
    console.error(`// Wrote updated code to ${opts.filePath}`);
  }

  console.log(res.rawCode);
  return true;
}

async function main() {
  const opts = parseArgs(process.argv);

  if (opts.prompt) {
    const ok = await executePrompt(opts.prompt, opts);
    process.exit(ok ? 0 : 2);
  }

  console.error('CodeOnly AI CLI — Strict Coding-Only REPL (type "exit" to quit)');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
    prompt: 'codeonly> ',
  });

  rl.prompt();
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      return;
    }
    if (trimmed === 'exit' || trimmed === 'quit') {
      rl.close();
      return;
    }
    await executePrompt(trimmed, opts);
    rl.prompt();
  });
}

main().catch((err) => {
  console.error(`// ERR_FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
