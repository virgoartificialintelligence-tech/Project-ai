import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { runChatAssistant, runCodeOnlyAI } from './core/index.js';
import type { CommunicationStyle, ConversationTurn, ProviderType, StrictnessMode, TaskMode } from './core/types.js';
import {
  COMMUNICATION_STYLES,
  PROVIDER_TYPES,
  STRICTNESS_MODES,
  TASK_MODES,
} from './core/validation.js';

interface CliOptions {
  mode: TaskMode | 'chat';
  strictness: StrictnessMode;
  communicationStyle: CommunicationStyle;
  language: string;
  provider: ProviderType;
  filePath?: string;
  referenceRepo?: string;
  write: boolean;
  prompt: string;
}

function parseArgs(argv: string[]): CliOptions {
  const args = argv.slice(2);
  let mode: TaskMode | 'chat' = 'chat';
  let strictness: StrictnessMode = 'pure';
  let communicationStyle: CommunicationStyle = 'strict';
  let language = 'auto';
  let provider: ProviderType = 'local';
  let filePath: string | undefined;
  let referenceRepo: string | undefined;
  let write = false;
  const promptParts: string[] = [];

  const invalid = (flag: string, value: string, allowed: readonly string[]): never => {
    throw new Error(`${flag} must be one of: ${allowed.join(', ')} (received "${value}").`);
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--mode' && args[i + 1]) {
      const value = args[++i];
      if (!TASK_MODES.includes(value as TaskMode)) invalid('--mode', value, TASK_MODES);
      mode = value as TaskMode;
    } else if (a === '--strictness' && args[i + 1]) {
      const value = args[++i];
      if (!STRICTNESS_MODES.includes(value as StrictnessMode)) invalid('--strictness', value, STRICTNESS_MODES);
      strictness = value as StrictnessMode;
    } else if (a === '--style' && args[i + 1]) {
      const value = args[++i];
      if (!COMMUNICATION_STYLES.includes(value as CommunicationStyle)) {
        invalid('--style', value, COMMUNICATION_STYLES);
      }
      communicationStyle = value as CommunicationStyle;
    } else if (a === '--lang' && args[i + 1]) language = args[++i];
    else if (a === '--provider' && args[i + 1]) {
      const value = args[++i];
      if (!PROVIDER_TYPES.includes(value as ProviderType)) invalid('--provider', value, PROVIDER_TYPES);
      provider = value as ProviderType;
    } else if (a === '--file' && args[i + 1]) filePath = args[++i];
    else if (a === '--reference-repo' && args[i + 1]) referenceRepo = args[++i];
    else if (a === '--write') write = true;
    else if (a === '--chat' || a === '--assistant') mode = 'chat';
    else promptParts.push(a);
  }

  return {
    mode,
    strictness,
    communicationStyle,
    language,
    provider,
    filePath,
    referenceRepo,
    write,
    prompt: promptParts.join(' ').trim(),
  };
}

async function executePrompt(prompt: string, opts: Omit<CliOptions, 'prompt'>, history: ConversationTurn[] = []): Promise<boolean> {
  let activeCode: string | undefined;
  let activeFilename: string | undefined;

  if (opts.filePath) {
    const resolved = path.resolve(opts.filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`File not found: ${opts.filePath}`);
    }
    activeCode = fs.readFileSync(resolved, 'utf8');
    activeFilename = path.basename(resolved);
  }

  if (opts.mode === 'chat') {
    if (opts.write) throw new Error('--write requires a coding --mode. Chat does not edit files.');
    const chat = await runChatAssistant({
      prompt,
      provider: opts.provider,
      history: [
        ...(activeCode
        ? [
            { role: 'user', content: `Attached file ${activeFilename ?? 'file'}:\n\`\`\`\n${activeCode}\n\`\`\`` },
            { role: 'assistant', content: 'I have the file contents and will use them as context.' },
          ] as ConversationTurn[]
        : []),
        ...history,
      ],
    });
    if (opts.communicationStyle === 'pair') {
      console.error('[Assistant]');
    }
    console.log(chat.content);
    if (!chat.model.startsWith('plugin:')) {
      history.push({ role: 'user', content: prompt }, { role: 'assistant', content: chat.content });
      history.splice(0, Math.max(0, history.length - 12));
    }
    return true;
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
    referenceRepoUrl: opts.referenceRepo,
  });

  if (!res.allowed) {
    console.error(res.rawCode);
    return false;
  }

  if (opts.communicationStyle === 'pair' && res.communication) {
    console.error(`[Pair] ${res.communication.message}`);
  }

  if (res.reference) {
    console.error(
      `// Reference concepts: ${res.reference.repository} — ` +
        `${res.reference.concepts.map((concept) => concept.name).join(', ') || 'none'}`
    );
    console.error('// Reference source was not imported; only high-level concepts were used.');
  }

  // Report verification on stderr so piped stdout stays clean for code output.
  const healed = res.intelligence?.healedIssues ?? 0;
  if (healed > 0) {
    console.error(`// Self-heal: ${healed} fix(es) confirmed by re-analysis`);
  }
  if (res.intelligence?.unhealedIssues) {
    console.error(
      `// Self-heal: ${res.intelligence.unhealedIssues} fixable issue(s) remain — review before use`
    );
  }
  if (res.verification) {
    console.error(`// Verification: ${res.verification.status}`);
    for (const check of res.verification.checks) {
      if (check.status === 'failed' || check.status === 'warned') {
        console.error(`//   ${check.status} ${check.name}: ${check.detail}`);
      }
    }
  }

  if (opts.write && opts.filePath && res.files[0]) {
    fs.writeFileSync(path.resolve(opts.filePath), res.files[0].content, 'utf8');
    console.error(`// Wrote updated code to ${opts.filePath}`);
  }

  console.log(res.rawCode);
  // A blocking verification failure means the output is unusable: non-zero exit.
  return !(res.verification?.blocking ?? false);
}

async function main() {
  const opts = parseArgs(process.argv);

  if (opts.prompt) {
    const ok = await executePrompt(opts.prompt, opts);
    process.exit(ok ? 0 : 2);
  }

  console.error(
    `Project AI CLI — ${opts.mode === 'chat' ? 'assistant' : 'coding'} REPL (type "exit" to quit). Use --mode generate for coding tasks.`
  );
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
    prompt: 'project-ai> ',
  });

  const history: ConversationTurn[] = [];
  rl.prompt();
  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed === 'exit' || trimmed === 'quit') break;
    if (trimmed) await executePrompt(trimmed, opts, history);
    rl.prompt();
  }
  rl.close();
}

main().catch((err) => {
  console.error(`// ERR_FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
