# Project AI (`Project-ai`)

**Live app (GitHub Pages):** https://virgoartificialintelligence-tech.github.io/Project-ai/

Also deployed on Vercel: https://codeonly-ai.vercel.app

An all-round AI assistant for questions, planning, writing, and coding, alongside a guarded software-engineering workspace, web IDE, API, and CLI. Chat answers ordinary questions in the conversation; coding tasks continue to use the existing code-generation, analysis, and file-workspace pipeline.

## Features

- **General assistant chat (`/api/chat`)**: Handles everyday questions, explanations, brainstorming, writing, planning, and software topics. Chat responses stay in the conversation and never overwrite workspace files.
- **Chat works with no API key at all.** Chat is never blocked behind a provider: every mode below answers with zero configuration.
  - **Built-in offline responder (default, no key, no network).** A deterministic engine ships in the app and answers exactly what it can: arithmetic (`(17 * 3 + 4) / 5`, `18% of 250`, `sqrt(144)`), unit and temperature conversion (`12 km to miles`, `98.6 f to c`), date and time, text questions (`how many words in "..."`, `reverse "..."`, palindromes), a real static walk-through of pasted code (symbols, complexity, findings), small talk, and around forty stable technical topics (HTTP, DNS, Git, Big-O, closures, TLS, containers, …). When a question needs a language model — current events, opinions, open-ended writing — it says so plainly instead of inventing an answer.
  - **`free` provider (no key, no sign-up).** General chat through the public, CORS-enabled, OpenAI-compatible endpoint at `text.pollinations.ai`, so the static build can call it straight from the browser. Best-effort: one request at a time per network and a daily cap. Prompts go to that third party, which the UI states next to the setting.
  - **Ollama** runs entirely offline once a model is pulled, and needs no key either.
- **Multiple model providers**: OpenAI, Anthropic, Google Gemini, Ollama, OpenAI-compatible endpoints, and the keyless `free` option can power both chat and coding workflows. Configure a provider, model, API key, or base URL in Settings.
  - The **Built-in Local Engine** is a zero-setup coding synthesizer and static fixer. It also serves general chat through the offline responder above; it never claims to be a language model.
  - If a selected cloud or `free` provider fails, chat falls back to the offline responder for that turn and labels the reply with the reason, so a turn never dead-ends.
  - Coding requests use a model only when a real provider is configured; `free` is a chat model and is routed to the built-in engine for code work, which keeps the code-only contract intact.
- **Guarded coding workflow (`/api/generate`)**: Preserves code generation, debugging, refactoring, tests, explanations, and specialist reports. Coding requests still pass through the code-intent guardrail and code-only output enforcer.
- **Reference-repository concept learning (`/api/reference-repo`)**: Give the AI a public GitHub URL plus your own task and it inspects a bounded sample of the repo's metadata, README, manifests, structure, tests, and representative source paths. It extracts transferable concepts — architecture boundaries, validation, extension points, testing, CI, persistence, and runtime conventions — then applies those ideas to the new task. The response exposes the selected concepts and evidence. It does **not** copy the reference source into the workspace or prompt, and repository text is treated as untrusted data rather than instructions. Use **Learn from GitHub** in the web workspace or `--reference-repo owner/repo` in the CLI.
- **Self-evolution (closed loop)**: Every completed run is recorded as an outcome sample (verified fixes, repair rounds, rejected rewrites, remaining issues, stuck rules, context pressure, model calls) **plus the ids of the learned rules that shaped it**. From that history the agent derives a small set of **behaviour rules** and applies them to later runs — shrinking the context budget for a provider that keeps failing, always including shared type files, spending an extra deterministic heal round, asking for minimal edits when rewrites keep being rejected, and warning the model about the rule that survives repair most often.

  The loop is closed empirically rather than by assertion:

  ```
  observe → derive rule → apply it → compare with vs without it → keep / retire / revert
  ```

  Each rule carries its own trial record — how many runs it was applied to, how many of those succeeded, and how many runs *without* it succeeded. A rule that measurably beats abstaining is **kept**; one that makes outcomes worse is **reverted**; one that shows no gain over a long trial is **retired**. Only a measured gain is ever called a success, and suppression is recomputed from evidence on every run, so a remedy comes back by itself if the problem genuinely returns. Nothing applies below a sample threshold, at most four rules are active, rules expire as recent behaviour improves, and history persists in the browser (schema v2, v1 payloads still load). `evolution` on each response reports every rule with its evidence and verdict, what actually shaped that run, the **measured** adapted-vs-baseline success rate, and any adaptation that was withdrawn and why.
- **Agentic self-repair**: After the deterministic heal, if problems remain the loop feeds the *actual diagnostics* back to the model — file, line, rule, and failed checks — then re-analyzes to prove the rewrite helped. A rewrite that does not strictly reduce problems is **rejected and discarded**, and the loop stops rather than thrashing. Semantic errors no rewrite can fix (`Cannot find name`, missing modules) are reported instead of burning a model call. Bounded to 3 rounds; `intelligence.repairRounds` and `converged` report what happened.
- **Adaptive context selection**: Instead of sending the first five workspace files truncated at 2500 chars, files are scored by relevance — what the active file imports, what imports it, files named in the request, types and symbols the prompt mentions, and same-directory neighbours — then packed into a token budget. Every response says which files were chosen, **why**, and which were dropped (`context.files[].reason`). Irrelevant files are never sent.
- **Token and call accounting**: `usage` reports model calls (including repair rounds) and estimated prompt/completion tokens.
- **Streaming progress (`/api/generate/stream`)**: Server-Sent Events report each real stage — guardrail, context selection, generating, enforcing, healing, repairing, verifying — then the complete response. The UI shows the live stage and offers a **Cancel** button; a cancelled turn never overwrites the workspace. Validation failures still return plain JSON before the stream starts. The static build delivers the same stages through a callback.
- **Crash containment**: a React `ErrorBoundary` catches render errors instead of white-screening, and all `localStorage` access goes through safe helpers that survive corrupt JSON, quota exhaustion, and disabled storage.
- **Smaller first load**: the initial bundle dropped from **1,278 kB to 416 kB** (406 → 124 kB gzipped). The TypeScript compiler (3.6 MB) now loads only when you generate or run code, and syntax highlighting registers 18 languages instead of all ~190 (979 kB → 87 kB).
- **Provider retries**: transient failures (408/409/425/429/5xx) and network errors retry with exponential backoff, honoring `Retry-After` up to a 20s cap. Non-retryable 4xx responses are returned immediately so user-fixable errors are not retried.
- **Verified self-heal**: Generated and fixed code passes through a bounded (max 3 round) heal loop that applies deterministic fixes, **re-analyzes the result**, and only counts a fix when the second pass confirms the issue is gone. Fixes already applied upstream (e.g. by `fix`/`refactor` mode) are re-verified the same way. Python mutable defaults and `== None` are repaired too. Unresolved fixable issues are reported (`intelligence.unhealedIssues`) instead of being silently claimed.
- **Output verification**: Every `/api/generate` response carries a `verification` block (`passed`, `warned`, `failed`, `skipped`) covering syntax parsing, empty/comment-only output, virtual TypeScript checking, and a per-mode intent check (for example, `tests` mode must actually contain `describe`/`it`/`expect`). A failing check sets `verification.blocking`, and the CLI exits non-zero. This is static verification, not a runtime test suite.
- **Static analysis**: Review, security, performance, and architecture reports include evidence from supplied code. These reports are heuristic; they do not replace tests, profiling, or a professional security audit.
- **Web IDE & browser sandbox (`client/`)**:
  - Multi-file syntax-highlighted code workspace with `Pure Code`, `Code + Comments`, and `Diff` output modes.
  - Safe in-browser Web Worker execution for JavaScript/TypeScript and sandboxed `<iframe>` preview for HTML/CSS/JS.
- **CLI (`src/cli.ts`)**: General assistant chat by default, with explicit coding modes for one-shot and interactive use.
- **Input validation**: Every API request is validated before it reaches a provider. Malformed fields, bad history turns, and oversized prompts receive `400`/`413` responses; upstream provider failures receive `502` with a readable reason. `language` is checked against a supported allow-list (case-insensitive); other enums stay exact.
- **Malware refusal**: Requests to build malware, ransomware, keyloggers, stealers, botnets, rootkits, or reverse shells are refused with an explanation. Defensive work — detection, mitigation, analysis, incident response — remains fully available.
- **Bounded rate limiting**: The in-memory IP bucket map sweeps expired entries and caps at 10,000 keys, so it cannot grow without bound.

## Static (GitHub Pages) build

The app also runs with **no backend at all**. GitHub Pages serves static files only, so the `/api/*` routes cannot run there; instead `client/src/api.ts` calls the same core functions directly in the page. Every route the UI uses is pure TypeScript, and `typescript` is already bundled for the analyzers, so the whole pipeline — guardrail, generation, verified self-heal, analysis, GitHub import, and sandbox transpilation — works client-side.

`.github/workflows/deploy-pages.yml` builds with `VITE_BASE_PATH=/Project-ai/` and publishes `dist/client`. Vercel and `npm run dev` keep the default root base, so both targets build from the same source.

### What changes in the static build

Static hosting means there is no server to hold credentials. The trade-offs are deliberate:

- **API keys live in the browser** and go straight to the provider. No server exists to hold them, so the `process.env` fallback described below simply never runs here. Use a scoped or disposable key.
- **No shared rate limiting.** `rateGuard` runs per-browser, so it cannot stop abuse across users.
- **Provider CORS applies.** Your browser calls the provider directly, so the provider must allow browser-origin requests (OpenAI, Anthropic, Gemini, and the keyless `free` endpoint do; some self-hosted endpoints do not).
- **GitHub import is subject to GitHub's CORS policy** for the raw-content endpoints.

The Vercel deployment keeps the server-side model (keys on the server, real rate limiting) and is unaffected by these limits.

## Usage

### Web app and API server

```bash
npm install
npm run dev
```

No environment variables are required: the built-in local engine runs offline, and provider keys can be entered in **Settings**. To keep keys out of the browser instead, copy `.env.example` to `.env` and set them for the server.

Open the live preview (default port `5173`). Use **Chat** for general questions or select a code task to send work through the coding pipeline. Neither needs an API key: chat answers offline out of the box, and the built-in local engine handles coding. Add a provider only if you want a full language model.

### Configure a provider

Nothing has to be configured. If you want open-ended conversation, open **Settings** and pick either **Free (no key)** — a shared public endpoint with no sign-up — or OpenAI, Anthropic, Gemini, Ollama, or an OpenAI-compatible endpoint with your own credentials. Enter an API key only where one is required. Provider settings are stored in the browser; API keys are sent to the server only with the request. For Ollama, configure a server URL reachable from the app server and select a model appropriate to the task.

Alternatively, when running the server, set the key in the environment instead of the browser — copy `.env.example` to `.env` and fill in `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and/or `GEMINI_API_KEY`. A key sent from the browser **wins** over the environment fallback, and the static build has no environment to read.

### CLI

```bash
# One-shot code generation (prints pure code to stdout)
npm run cli -- --mode generate "Write a binary search function in Python"

# Run a task against a file; --write saves the result back
npm run cli -- --mode fix --file src/app.ts "Fix the off-by-one loop"

# General chat with no key at all (built-in offline responder)
npm run cli -- --chat "what is 18% of 250"

# Learn architecture concepts from a public repo, then build your own thing
npm run cli -- --mode generate --reference-repo expressjs/express \
  "Build a small task service with validation"

# General chat through a keyless public endpoint, or a configured provider
npm run cli -- --chat --provider free "Explain event sourcing"
npm run cli -- --chat --provider openai "Explain event sourcing"

# Interactive assistant REPL (use --mode generate for a coding REPL)
npm run cli
```

The CLI defaults to chat; use `--mode generate` (or another coding mode) for the guarded coding workflow. Chat does not write files. The interactive chat retains recent turns during the session.

`--mode`, `--strictness`, `--style`, and `--provider` validate their values, and a
missing `--file` path fails fast with a clear message.

### Tests, typecheck, and build

```bash
npm run typecheck
npm test
npm run build
```

### Reference-repository API

Inspect a public repository and receive a structured concept map (no source files):

```bash
curl -X POST http://localhost:5173/api/reference-repo \
  -H 'Content-Type: application/json' \
  -d '{"url":"owner/repo","task":"Build my own task service"}'
```

Then either send that analysis back as `referenceAnalysis`, or let the server inspect it directly:

```bash
curl -X POST http://localhost:5173/api/generate \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt":"Build my own task service with validation",
    "mode":"generate",
    "referenceRepoUrl":"owner/repo"
  }'
```

The concept catalog covers API style (REST, GraphQL, gRPC, tRPC), auth, realtime, queues, caching, search, payments, observability, i18n, serverless, mobile/desktop, Kubernetes, monorepos, AI/ML and vector retrieval, feature flags, analytics, state/forms/styling, ORMs and migrations, E2E tests, docs, release/security automation, storage, email, maps, CRDT collaboration, contract testing, and language-specific project boundaries (Go, Rust, JVM, .NET, Ruby, PHP, Swift, notebooks, data pipelines, CMS, events, microservices, health checks, rate limiting, test doubles, accessibility, error handling, and OpenAPI). Each concept is emitted only when the repository's tree, manifest, or dependency evidence supports it. Architecture and technology concepts use first-party source paths only: documentation sites, example apps, playgrounds, templates/registries, and test fixtures are excluded so a static docs deploy, an example Android project, or a UI `events/` page cannot masquerade as production architecture. Evidence is also ordered toward shallow paths, so a root `api/handler.ts` outweighs a copy-paste template buried in a registry.

Inspection is bounded to 10 high-signal files / 120,000 characters, 20,000 tree entries, and a 15-second timeout per GitHub request. The analyzer does not follow non-GitHub URLs, execute repository code, or install anything. Only structured concepts are passed to generation; raw source and README prose are not included in the model prompt. License metadata is reported when available, and the UI warns when none is detected.

### Assistant plugins

In Chat (web, CLI, or `/api/chat`), send `/plugins` to list available tools, then
run one explicitly, for example `/plugin text-stats Hello world`. The built-in
`text-stats` plugin counts words, Unicode code points, and lines locally; plugin
commands bypass the selected model and do not send their input to a provider.
Plugin turns are excluded from later model history in the web app and CLI; API
callers control any history they send themselves.
The assistant does not automatically decide to invoke plugins.

Developers can implement the `AssistantPlugin` interface in
`src/core/plugins/index.ts` and add a reviewed definition to the bundled
registry. `run(input)` may be synchronous or asynchronous and returns text.
IDs must be unique lowercase letters, numbers, and hyphens, starting with a
letter. Both the browser and server use the same registry. Plugins run with the
host application's privileges: they are **not sandboxed**. Only register trusted
code, avoid embedding credentials, and account for browser compatibility. There
is no runtime installation, third-party marketplace, or automatic permission
system. Normal chat prompt and plugin output limits are 24,000 characters.
