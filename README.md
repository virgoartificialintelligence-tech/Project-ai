# CodeOnly AI (`Project-ai`)

A strict **coding-only AI** web IDE, API, and CLI engine that accepts software-engineering tasks and returns code, patches, or structured engineering reports.

## Key Features

- **Strict Coding Guardrail (`src/core/guardrail.ts`)**: Evaluates incoming prompts for software engineering intent, programming languages, debugging traces, SQL, DevOps, or code context. Rejects non-coding queries (trivia, creative prose, casual chat) and prompt-injection bypasses fail-closed.
- **Zero-Prose Enforcer (`src/core/enforcer.ts`)**: Strips conversational filler from LLM responses, parses multi-file fenced code blocks (`// file: ...`), and supports three output modes:
  - `pure` — Code without conversational prose.
  - `comments` — Code with technical notes strictly inside valid inline comments.
  - `diff` — Unified diff patch against the active editor code.
  - Specialist analysis modes return JSON reports instead of code or diffs.
- **Built-in Local Engine + BYOK LLM Providers (`src/core/providers.ts`)**:
  - Works out of the box with zero API keys via `codeonly-local-v1` (supports algorithm/API/UI/SQL/Docker synthesis, bug-fixing, refactoring, test generation, and static analysis).
  - Local specialist modes (`review`, `security`, `performance`, `architecture`) provide code findings and a project dependency/cycle map. Reports are heuristic; they do not replace tests, profiling, or a security audit.
  - Supports **OpenAI**, **Anthropic**, **Google Gemini**, **Ollama (local)**, and **OpenAI-compatible** endpoints.
- **Web IDE & Browser Sandbox (`client/`)**:
  - Multi-file syntax-highlighted code studio (`Pure Code` / `Code + Comments` / `Diff`).
  - Safe in-browser **Web Worker** execution for JavaScript/TypeScript and sandboxed `<iframe>` live preview for HTML/CSS/JS.
- **CLI Tool (`src/cli.ts`)**: One-shot or interactive terminal REPL.

## Usage

### Web IDE & API Server
```bash
npm install
npm run dev
```
Open the live preview (default port `5173`).

### CLI
```bash
# One-shot generation (prints pure code to stdout)
npm run cli -- "Write a binary search function in Python"

# Non-coding query (exits non-zero with ERR_CODE_ONLY_POLICY)
npm run cli -- "Tell me a joke"

# Interactive REPL
npm run cli
```

### Tests & Typecheck
```bash
npm run typecheck
npm test
npm run build
```
