import readline from 'node:readline';
import { runCodeOnlyAI } from './core/index.js';
import type { ProviderType, StrictnessMode, TaskMode } from './core/types.js';

function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  let mode: TaskMode | undefined;
  let strictness: StrictnessMode = 'pure';
  let language = 'auto';
  let provider: ProviderType = 'local';
  const promptParts: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--mode' && args[i + 1]) mode = args[++i] as TaskMode;
    else if (a === '--strictness' && args[i + 1]) strictness = args[++i] as StrictnessMode;
    else if (a === '--lang' && args[i + 1]) language = args[++i];
    else if (a === '--provider' && args[i + 1]) provider = args[++i] as ProviderType;
    else promptParts.push(a);
  }

  return { mode, strictness, language, provider, prompt: promptParts.join(' ').trim() };
}

async function executePrompt(
  prompt: string,
  opts: { mode?: TaskMode; strictness: StrictnessMode; language: string; provider: ProviderType }
): Promise<boolean> {
  const res = await runCodeOnlyAI({
    prompt,
    mode: opts.mode,
    strictness: opts.strictness,
    language: opts.language,
    provider: opts.provider,
  });

  if (!res.allowed) {
    console.error(res.rawCode);
    return false;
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
