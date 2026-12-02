# Project AI (`Project-ai`)

A general-purpose AI chat assistant alongside a guarded software-engineering workspace, web IDE, API, and CLI. Chat answers ordinary questions in the conversation; coding tasks continue to use the existing code-generation, analysis, and file-workspace pipeline.

## Features

- **General assistant chat (`/api/chat`)**: Handles everyday questions, explanations, brainstorming, writing, planning, and software topics. Chat responses stay in the conversation and never overwrite workspace files.
- **Multiple model providers**: OpenAI, Anthropic, Google Gemini, Ollama, and OpenAI-compatible endpoints can power both chat and coding workflows. Configure a provider, model, API key, or base URL in Settings.
  - The **Built-in Local Engine** is a zero-setup coding synthesizer and static fixer. It does not provide general-purpose chat.
  - Ollama can run without a cloud key; choose a general-purpose model for chat if the configured model is code-specialized.
- **Guarded coding workflow (`/api/generate`)**: Preserves code generation, debugging, refactoring, tests, explanations, and specialist reports. Coding requests still pass through the code-intent guardrail and code-only output enforcer.
- **Static analysis**: Review, security, performance, and architecture reports include evidence from supplied code. These reports are heuristic; they do not replace tests, profiling, or a professional security audit.
- **Web IDE & browser sandbox (`client/`)**:
  - Multi-file syntax-highlighted code workspace with `Pure Code`, `Code + Comments`, and `Diff` output modes.
  - Safe in-browser Web Worker execution for JavaScript/TypeScript and sandboxed `<iframe>` preview for HTML/CSS/JS.
- **CLI (`src/cli.ts`)**: Code-focused one-shot and interactive terminal interface, plus `--chat` for general questions through a configured provider.
- **Input validation**: Every API request is validated before it reaches a provider. Malformed fields, bad history turns, and oversized prompts receive `400`/`413` responses; upstream provider failures receive `502` with a readable reason.

## Usage

### Web app and API server

```bash
npm install
npm run dev
```

Open the live preview (default port `5173`). Use **Chat** for general questions or select a code task to send work through the coding pipeline. Chat requires a configured chat-capable model; the built-in local engine remains available for coding without an API key.

### Configure a provider

Open **Settings** and select OpenAI, Anthropic, Gemini, Ollama, or an OpenAI-compatible endpoint. Enter an API key when required. Provider settings are stored in the browser; API keys are sent to the server only with the request. For Ollama, configure a server URL reachable from the app server and select a model appropriate to the task.

### CLI

```bash
# One-shot code generation (prints pure code to stdout)
npm run cli -- "Write a binary search function in Python"

# Run a task against a file; --write saves the result back
npm run cli -- --mode fix --file src/app.ts "Fix the off-by-one loop"

# General chat through a configured provider (local engine is code-only)
npm run cli -- --chat --provider openai "Explain event sourcing"

# Interactive code-focused REPL
npm run cli
```

`--mode`, `--strictness`, `--style`, and `--provider` validate their values, and a
missing `--file` path fails fast with a clear message.

### Tests, typecheck, and build

```bash
npm run typecheck
npm test
npm run build
```
