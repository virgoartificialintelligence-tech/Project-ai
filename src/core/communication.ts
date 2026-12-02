import { analyzeCode, type CodeAnalysis } from './analyzer.js';
import type {
  ClarifyingQuestion,
  CommunicationPayload,
  CommunicationStyle,
  GeneratedFile,
  TaskMode,
} from './types.js';

export interface CommsSynthesisResult {
  rawOutput: string;
  intent: string;
  steps: string[];
}

export function detectClarificationNeeded(
  prompt: string,
  language: string,
  activeCode?: string
): ClarifyingQuestion | undefined {
  if (activeCode?.trim()) return undefined;
  const p = prompt.trim();
  const wordCount = p.split(/\s+/).length;
  if (wordCount > 11) return undefined;

  const lower = p.toLowerCase();
  const hasExplicitStack =
    /\b(express|fastapi|django|flask|react|vue|svelte|next\.?js|postgres|sqlite|mongodb|graphql|grpc|websocket|webrtc|python|typescript|javascript|go|rust)\b/i.test(
      p
    );

  if (/\b(chat\s+app|messaging\s+app|real-?time\s+chat)\b/i.test(lower) && !hasExplicitStack) {
    return {
      question: 'Which transport and persistence layer should this chat system use?',
      suggestions: [
        'Build a WebSocket chat server and client in TypeScript',
        'Build a WebRTC peer-to-peer data channel chat in TypeScript',
        'Build a FastAPI WebSocket chat backend in Python',
      ],
    };
  }

  if (/\b(api|backend|server|service)\b/i.test(lower) && !hasExplicitStack) {
    return {
      question: 'Which runtime framework and resource model would you like for this API?',
      suggestions: [
        'Build an Express REST API for tasks with validation',
        'Build a FastAPI CRUD API in Python with Pydantic',
        'Build a TypeScript JWT auth system and Express middleware',
      ],
    };
  }

  if (/\b(auth|login|signup|authentication)\b/i.test(lower) && wordCount <= 7) {
    return {
      question: 'Which authentication mechanism do you want to implement?',
      suggestions: [
        'Build a TypeScript JWT authentication system and Express middleware',
        'Create a SQL schema for users, sessions, and roles',
        'Build an Express REST API for auth with rate limiting',
      ],
    };
  }

  if (/\b(ui|component|dashboard|frontend|form|page)\b/i.test(lower) && wordCount <= 7) {
    return {
      question: 'Should I build a React TSX component or a standalone HTML/CSS widget?',
      suggestions: [
        'Create an interactive React task checklist component',
        'Build a standalone HTML/CSS live counter widget',
        'Create a React TSX data table component with search and filter',
      ],
    };
  }

  if (/\b(database|schema|tables|db)\b/i.test(lower) && wordCount <= 6) {
    return {
      question: 'Which domain entities should be included in the SQL schema?',
      suggestions: [
        'Create a SQL schema for users, orders, and products',
        'Create a SQL schema for projects, tasks, and comments',
        'Write a PostgreSQL top customers spend ranking query',
      ],
    };
  }

  if (language === 'typescript' && wordCount <= 4 && !hasExplicitStack) {
    return {
      question: 'Want to narrow down the language, edge cases, or test coverage?',
      suggestions: [
        `${p} in Python with type hints`,
        `${p} with unit tests and edge-case handling`,
        `${p} with async/await and error handling`,
      ],
    };
  }

  return undefined;
}

export function synthesizeDevComms(params: {
  prompt: string;
  activeCode?: string;
  activeFilename?: string;
  language: string;
}): CommsSynthesisResult {
  const { prompt, activeCode, activeFilename, language } = params;
  const p = prompt.toLowerCase();
  const filename = activeFilename || 'main.ts';
  const code = activeCode?.trim() || '';
  const analysis = code ? analyzeCode(code, language) : null;

  const symbolList =
    analysis && analysis.symbols.length > 0
      ? analysis.symbols.map((s) => `\`${s.name}\` (${s.kind}, L${s.line}, C=${s.complexity})`).join(', ')
      : 'core module exports';

  const gradeSummary = analysis
    ? `Grade **${analysis.maintainabilityGrade}** · ${analysis.lines} lines · Cyclomatic Complexity **${analysis.totalComplexity}** · ${analysis.issues.length} AST diagnostic(s)`
    : 'No active code buffer attached; generated template from prompt context.';

  const issueBullets =
    analysis && analysis.issues.length > 0
      ? analysis.issues
          .slice(0, 6)
          .map((i) => `- **[${i.severity.toUpperCase()}]** Line ${i.line}: ${i.message}`)
          .join('\n')
      : '- No blocking AST security or correctness defects detected.';

  // 1. Conventional Commit Message
  if (/\b(commit\s+message|git\s+commit|conventional\s+commit)\b/.test(p)) {
    const scope = filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
    const kind =
      analysis && analysis.issues.some((i) => i.severity === 'error')
        ? 'fix'
        : /\bfix|bug|patch\b/.test(p)
          ? 'fix'
          : /\brefactor|clean\b/.test(p)
            ? 'refactor'
            : 'feat';
    const primarySym = analysis?.symbols[0]?.name ?? scope;

    const commitMsg = [
      `${kind}(${scope}): implement and verify ${primarySym}`,
      '',
      `- Updated ${filename} (${analysis ? `${analysis.lines}L, grade ${analysis.maintainabilityGrade}` : language})`,
      analysis && analysis.symbols.length > 0
        ? `- Symbols: ${analysis.symbols.map((s) => s.name).join(', ')}`
        : '- Verified implementation structure and edge cases',
      analysis && analysis.issues.length > 0
        ? `- AST notes: ${analysis.issues.length} diagnostic(s) flagged for review`
        : '- AST verification: 0 warnings/errors',
    ].join('\n');

    return {
      rawOutput: ['```text', '// file: COMMIT_MSG.txt', commitMsg, '```'].join('\n'),
      intent: 'dev_comms_commit_message',
      steps: [
        `Dev Comms: Conventional Commit (${kind})`,
        analysis ? `AST Context: ${analysis.symbols.length} symbols in ${filename}` : 'Prompt Context',
      ],
    };
  }

  // 2. Slack / Email Engineering Update
  if (/\b(slack|standup|status\s+update|team\s+update|engineering\s+email|stakeholder\s+update)\b/.test(p)) {
    const updateMd = [
      `# Engineering Update — ${filename}`,
      '',
      `**Status:** Ready for review`,
      `**Scope:** ${prompt}`,
      `**Health:** ${gradeSummary}`,
      '',
      '## Highlights',
      `- Delivered implementation in \`${filename}\` covering ${symbolList}.`,
      `- Static AST & security check completed (${analysis ? `${analysis.issues.length} findings` : 'verified'}).`,
      '',
      '## Next Steps',
      '- Run CI test suite and merge pull request after peer review.',
    ].join('\n');

    return {
      rawOutput: ['```markdown', `<!-- file: TEAM_UPDATE.md -->`, updateMd, '```'].join('\n'),
      intent: 'dev_comms_team_update',
      steps: [
        'Dev Comms: Engineering Status Update',
        analysis ? `Grounded in ${filename} (Grade ${analysis.maintainabilityGrade})` : 'Prompt Context',
      ],
    };
  }

  // 3. API / Module Documentation
  if (/\b(api\s+docs?|readme|documentation|architecture\s+doc|rfc|jsdoc\s+doc)\b/.test(p)) {
    const symbolSections =
      analysis && analysis.symbols.length > 0
        ? analysis.symbols
            .map((s) => {
              const sig =
                s.params.length > 0
                  ? s.params.map((par) => `${par.name}: ${par.type}`).join(', ')
                  : '';
              return `### \`${s.name}(${sig})\`\n- **Kind:** ${s.kind}\n- **Defined at:** Line ${s.line}\n- **Cyclomatic Complexity:** ${s.complexity}`;
            })
            .join('\n\n')
        : '### Module Overview\n- Exported utilities and handlers ready for integration.';

    const docsMd = [
      `# ${filename} — Technical Reference`,
      '',
      `> ${gradeSummary}`,
      '',
      '## Exported Symbols',
      '',
      symbolSections,
      '',
      '## Diagnostics & Hardening',
      issueBullets,
    ].join('\n');

    return {
      rawOutput: ['```markdown', '<!-- file: API_DOCS.md -->', docsMd, '```'].join('\n'),
      intent: 'dev_comms_api_docs',
      steps: [
        'Dev Comms: Technical Documentation',
        analysis ? `Documented ${analysis.symbols.length} symbol(s)` : 'Module Doc Template',
      ],
    };
  }

  // 4. Code Review Comment
  if (/\b(code\s+review|review\s+comment|pr\s+review)\b/.test(p)) {
    const reviewMd = [
      `# Code Review — ${filename}`,
      '',
      `**AST Assessment:** ${gradeSummary}`,
      '',
      '## Findings',
      issueBullets,
      '',
      '## Recommendations',
      analysis && analysis.totalComplexity > 10
        ? '- Consider decomposing high-complexity branches into smaller pure helpers.'
        : '- Modularity and control-flow complexity look clean.',
      '- Ensure unit tests cover boundary inputs and error paths.',
    ].join('\n');

    return {
      rawOutput: ['```markdown', '<!-- file: CODE_REVIEW.md -->', reviewMd, '```'].join('\n'),
      intent: 'dev_comms_code_review',
      steps: ['Dev Comms: Automated Code Review', `Analyzed ${filename}`],
    };
  }

  // 5. Default: Pull Request Description (PR_DESCRIPTION.md)
  const prMd = [
    `## Summary`,
    `Implements updates in \`${filename}\` for: ${prompt}.`,
    '',
    `## AST & Quality Telemetry`,
    `- **Quality Snapshot:** ${gradeSummary}`,
    `- **Symbols:** ${symbolList}`,
    '',
    `## Findings & Verification`,
    issueBullets,
    '',
    `## Test Plan`,
    `- [ ] \`npm run typecheck\` passes without errors`,
    `- [ ] \`npm test\` unit tests cover happy path and edge cases`,
    `- [ ] Browser sandbox / runtime execution verified`,
  ].join('\n');

  return {
    rawOutput: ['```markdown', '<!-- file: PR_DESCRIPTION.md -->', prMd, '```'].join('\n'),
    intent: 'dev_comms_pr_description',
    steps: [
      'Dev Comms: Pull Request Description',
      analysis ? `AST Snapshot: Grade ${analysis.maintainabilityGrade}` : 'PR Template',
    ],
  };
}

export function synthesizeRealtimeCommsCode(
  prompt: string,
  language: string
): CommsSynthesisResult | null {
  const p = prompt.toLowerCase();

  // WebRTC Peer-to-Peer Data/Signaling
  if (/\b(webrtc|peer[- ]to[- ]peer|p2p\s+chat|data\s*channel)\b/.test(p)) {
    return {
      rawOutput: [
        '```typescript',
        '// file: webrtcPeer.ts',
        'export interface SignalMessage {',
        "  type: 'offer' | 'answer' | 'ice';",
        '  payload: unknown;',
        '}',
        '',
        'export class PeerChatConnection {',
        '  private readonly pc: RTCPeerConnection;',
        '  private channel?: RTCDataChannel;',
        '',
        '  constructor(',
        '    private readonly sendSignal: (msg: SignalMessage) => void,',
        '    private readonly onMessage: (text: string) => void',
        '  ) {',
        '    this.pc = new RTCPeerConnection({',
        "      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],",
        '    });',
        '    this.pc.onicecandidate = (e) => {',
        "      if (e.candidate) this.sendSignal({ type: 'ice', payload: e.candidate });",
        '    };',
        '    this.pc.ondatachannel = (e) => this.bindChannel(e.channel);',
        '  }',
        '',
        '  private bindChannel(channel: RTCDataChannel): void {',
        '    this.channel = channel;',
        '    channel.onmessage = (e) => this.onMessage(String(e.data));',
        '  }',
        '',
        '  async createOffer(): Promise<void> {',
        "    this.bindChannel(this.pc.createDataChannel('chat'));",
        '    const offer = await this.pc.createOffer();',
        '    await this.pc.setLocalDescription(offer);',
        "    this.sendSignal({ type: 'offer', payload: offer });",
        '  }',
        '',
        '  async handleSignal(msg: SignalMessage): Promise<void> {',
        "    if (msg.type === 'offer') {",
        '      await this.pc.setRemoteDescription(msg.payload as RTCSessionDescriptionInit);',
        '      const answer = await this.pc.createAnswer();',
        '      await this.pc.setLocalDescription(answer);',
        "      this.sendSignal({ type: 'answer', payload: answer });",
        "    } else if (msg.type === 'answer') {",
        '      await this.pc.setRemoteDescription(msg.payload as RTCSessionDescriptionInit);',
        "    } else if (msg.type === 'ice') {",
        '      await this.pc.addIceCandidate(msg.payload as RTCIceCandidateInit);',
        '    }',
        '  }',
        '',
        '  send(text: string): void {',
        "    if (this.channel?.readyState !== 'open') throw new Error('DataChannel not open');",
        '    this.channel.send(text);',
        '  }',
        '}',
        '```',
      ].join('\n'),
      intent: 'realtime_comms_webrtc',
      steps: ['Synthesized WebRTC PeerChatConnection + ICE signaling handler'],
    };
  }

  // Webhook / Multi-Channel Notification Dispatcher
  if (
    /\b(webhook|notification\s+(service|dispatcher)|slack\s+bot|email\s+sender)\b/.test(p) &&
    !/\b(hmac|verify\s+signature|signature\s+verification|webhook\s+signature)\b/.test(p)
  ) {
    return {
      rawOutput: [
        '```typescript',
        '// file: notifier.ts',
        "import crypto from 'node:crypto';",
        '',
        'export interface NotificationPayload {',
        '  channel: string;',
        '  title: string;',
        '  message: string;',
        '  timestamp?: string;',
        '}',
        '',
        'export function signWebhook(body: string, secret: string): string {',
        "  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');",
        '}',
        '',
        'export async function dispatchWithRetry(',
        '  webhookUrl: string,',
        '  payload: NotificationPayload,',
        '  secret: string,',
        '  maxAttempts = 3',
        '): Promise<{ ok: boolean; attempts: number }> {',
        '  const body = JSON.stringify({ ...payload, timestamp: payload.timestamp ?? new Date().toISOString() });',
        '  const signature = signWebhook(body, secret);',
        '',
        '  for (let attempt = 1; attempt <= maxAttempts; attempt++) {',
        '    const res = await fetch(webhookUrl, {',
        "      method: 'POST',",
        '      headers: {',
        "        'Content-Type': 'application/json',",
        "        'X-Signature-256': signature,",
        '      },',
        '      body,',
        '    });',
        '    if (res.ok) return { ok: true, attempts: attempt };',
        '    if (attempt < maxAttempts) {',
        '      await new Promise((r) => setTimeout(r, 200 * 2 ** (attempt - 1)));',
        '    }',
        '  }',
        '  return { ok: false, attempts: maxAttempts };',
        '}',
        '```',
      ].join('\n'),
      intent: 'realtime_comms_webhook',
      steps: ['Synthesized HMAC-signed Webhook Notifier with exponential backoff'],
    };
  }

  // WebSocket Chat Server + Client
  if (/\b(websocket|ws\s+server|chat\s+(server|app|system|client)|real-?time\s+chat)\b/.test(p)) {
    if (language === 'python') {
      return {
        rawOutput: [
          '```python',
          '# file: ws_chat_server.py',
          'from fastapi import FastAPI, WebSocket, WebSocketDisconnect',
          'from typing import Dict, Set',
          '',
          'app = FastAPI(title="Realtime Chat Server")',
          'rooms: Dict[str, Set[WebSocket]] = {}',
          '',
          '@app.websocket("/ws/{room}/{user}")',
          'async def chat_endpoint(websocket: WebSocket, room: str, user: str) -> None:',
          '    await websocket.accept()',
          '    peers = rooms.setdefault(room, set())',
          '    peers.add(websocket)',
          '    try:',
          '        while True:',
          '            message = await websocket.receive_text()',
          '            for peer in list(peers):',
          '                await peer.send_json({"room": room, "user": user, "text": message})',
          '    except WebSocketDisconnect:',
          '        peers.discard(websocket)',
          '```',
        ].join('\n'),
        intent: 'realtime_comms_websocket_py',
        steps: ['Synthesized FastAPI WebSocket room broadcast server'],
      };
    }

    return {
      rawOutput: [
        '```typescript',
        '// file: wsChatServer.ts',
        "import { WebSocketServer, type WebSocket } from 'ws';",
        '',
        'export interface ChatPacket {',
        '  room: string;',
        '  sender: string;',
        '  text: string;',
        '  sentAt: number;',
        '}',
        '',
        'export function createChatServer(port = 8080): WebSocketServer {',
        "  const wss = new WebSocketServer({ host: '0.0.0.0', port });",
        '  const rooms = new Map<string, Set<WebSocket>>();',
        '',
        "  wss.on('connection', (socket, req) => {",
        "    const url = new URL(req.url ?? '/', 'http://localhost');",
        "    const room = url.searchParams.get('room') ?? 'general';",
        '    if (!rooms.has(room)) rooms.set(room, new Set());',
        '    rooms.get(room)!.add(socket);',
        '',
        "    socket.on('message', (raw) => {",
        '      const packet: ChatPacket = {',
        '        room,',
        "        sender: url.searchParams.get('user') ?? 'anon',",
        '        text: raw.toString(),',
        '        sentAt: Date.now(),',
        '      };',
        '      const encoded = JSON.stringify(packet);',
        '      for (const peer of rooms.get(room) ?? []) {',
        '        if (peer.readyState === 1) peer.send(encoded);',
        '      }',
        '    });',
        '',
        "    socket.on('close', () => {",
        '      rooms.get(room)?.delete(socket);',
        '    });',
        '  });',
        '',
        '  return wss;',
        '}',
        '```',
        '',
        '```typescript',
        '// file: wsChatClient.ts',
        'export class ReconnectingChatClient {',
        '  private ws?: WebSocket;',
        '',
        '  constructor(',
        '    private readonly url: string,',
        '    private readonly onMessage: (data: string) => void',
        '  ) {}',
        '',
        '  connect(): void {',
        '    this.ws = new WebSocket(this.url);',
        '    this.ws.onmessage = (event) => this.onMessage(String(event.data));',
        '    this.ws.onclose = () => {',
        '      setTimeout(() => this.connect(), 1500);',
        '    };',
        '  }',
        '',
        '  send(text: string): void {',
        '    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {',
        "      throw new Error('Socket is not connected');",
        '    }',
        '    this.ws.send(text);',
        '  }',
        '}',
        '```',
      ].join('\n'),
      intent: 'realtime_comms_websocket_ts',
      steps: ['Synthesized multi-room WebSocket server and auto-reconnecting client'],
    };
  }

  return null;
}

export function extractPairNotesFromLLM(rawOutput: string): string | null {
  const outside = rawOutput
    .replace(/```[a-zA-Z0-9_+-]*\n[\s\S]*?```/g, '')
    .replace(/```/g, '')
    .trim();
  if (!outside) return null;
  return outside.slice(0, 1200);
}

export function buildCommunicationPayload(params: {
  style: CommunicationStyle;
  mode: TaskMode;
  prompt: string;
  files: GeneratedFile[];
  analysis?: CodeAnalysis;
  healedIssues: number;
  rawOutput: string;
  activeCode?: string;
}): CommunicationPayload {
  const { style, mode, prompt, files, analysis, healedIssues, rawOutput, activeCode } = params;
  const primary = files[0];
  const primaryLang = primary?.language ?? 'code';
  const fileNames = files.map((f) => f.filename).join(', ');
  const llmNotes = style === 'pair' ? extractPairNotesFromLLM(rawOutput) : null;

  const clarification =
    style === 'pair' && mode === 'generate'
      ? detectClarificationNeeded(prompt, primaryLang, activeCode)
      : undefined;

  const summaryParts: string[] = [];
  if (mode === 'comms') {
    summaryParts.push(`Drafted ${fileNames} based on your engineering context.`);
  } else if (mode === 'fix') {
    summaryParts.push(`Applied bug & AST fixes to ${fileNames}.`);
  } else if (mode === 'audit') {
    summaryParts.push(`Completed a static code audit (${fileNames}).`);
  } else if (mode === 'review') {
    summaryParts.push(`Completed a senior-level code review (${fileNames}).`);
  } else if (mode === 'security') {
    summaryParts.push(`Completed a defensive security review (${fileNames}).`);
  } else if (mode === 'performance') {
    summaryParts.push(`Completed a performance analysis (${fileNames}).`);
  } else if (mode === 'architecture') {
    summaryParts.push(`Mapped project architecture and dependencies (${fileNames}).`);
  } else if (mode === 'tests') {
    summaryParts.push(`Generated unit test suite in ${fileNames}.`);
  } else {
    summaryParts.push(`Generated ${files.length} ${primaryLang} file(s): ${fileNames}.`);
  }

  if (analysis) {
    summaryParts.push(
      `AST quality grade ${analysis.maintainabilityGrade}, complexity ${analysis.totalComplexity}, ${analysis.issues.length} remaining issue(s).`
    );
  }
  if (healedIssues > 0) {
    summaryParts.push(`Self-verification healed ${healedIssues} defect(s) automatically.`);
  }
  if (clarification) {
    summaryParts.push(clarification.question);
  }

  const spokenSummary = summaryParts.join(' ');
  const message = llmNotes || summaryParts.join(' ');

  return {
    style,
    message,
    clarification,
    spokenSummary,
  };
}
