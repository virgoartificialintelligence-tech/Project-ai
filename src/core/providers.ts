import { runLocalEngineWithTrace } from './localEngine.js';
import { buildSystemPrompt } from './prompts.js';
import type { CommunicationStyle, ConversationTurn, ProviderType, StrictnessMode, TaskMode } from './types.js';

export interface ProviderCallParams {
  provider: ProviderType;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  prompt: string;
  mode: TaskMode;
  strictness: StrictnessMode;
  communicationStyle?: CommunicationStyle;
  language: string;
  activeCode?: string;
  activeFilename?: string;
  projectFiles?: Array<{ filename: string; language: string; content: string }>;
  history?: ConversationTurn[];
}

export interface ProviderCallResult {
  rawOutput: string;
  modelUsed: string;
  intent?: string;
  steps?: string[];
}

export const DEFAULT_MODELS: Record<ProviderType, string> = {
  local: 'codeonly-local-v1',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
  gemini: 'gemini-2.0-flash',
  ollama: 'qwen2.5-coder:7b',
  'openai-compatible': 'gpt-4o-mini',
};

function buildUserMessage(
  prompt: string,
  activeCode?: string,
  language?: string,
  activeFilename?: string,
  projectFiles?: Array<{ filename: string; language: string; content: string }>
): string {
  const sections = [prompt];
  if (activeCode?.trim()) {
    sections.push(
      `Active file (${activeFilename || language || 'code'}):\n\`\`\`${language || ''}\n${activeCode}\n\`\`\``
    );
  }
  const otherFiles = (projectFiles ?? []).filter(
    (f) => f.filename !== activeFilename && f.content.trim()
  );
  if (otherFiles.length > 0) {
    const context = otherFiles
      .slice(0, 5)
      .map((f) => `// file: ${f.filename}\n${f.content.slice(0, 2500)}`)
      .join('\n\n');
    sections.push(`Additional workspace files:\n\`\`\`\n${context}\n\`\`\``);
  }
  return sections.join('\n\n');
}

export async function callCodingProvider(params: ProviderCallParams): Promise<ProviderCallResult> {
  const provider = params.provider ?? 'local';
  const modelUsed = params.model?.trim() || DEFAULT_MODELS[provider];

  if (provider === 'local') {
    const localResult = runLocalEngineWithTrace({
      prompt: params.prompt,
      mode: params.mode,
      strictness: params.strictness,
      language: params.language,
      activeCode: params.activeCode,
      activeFilename: params.activeFilename,
      projectFiles: params.projectFiles,
    });
    return {
      rawOutput: localResult.rawOutput,
      modelUsed,
      intent: localResult.intent,
      steps: localResult.steps,
    };
  }

  const systemPrompt = buildSystemPrompt({
    mode: params.mode,
    strictness: params.strictness,
    language: params.language,
    communicationStyle: params.communicationStyle,
  });
  const userMessage = buildUserMessage(
    params.prompt,
    params.activeCode,
    params.language,
    params.activeFilename,
    params.projectFiles
  );

  if (provider === 'openai' || provider === 'openai-compatible') {
    const apiKey = params.apiKey?.trim() || process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error(`Missing API key for ${provider}. Provide an API key in Settings or switch to Built-in Local Engine.`);
    }
    const base = (params.baseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const messages = [
      { role: 'system', content: systemPrompt },
      ...(params.history ?? []).slice(-6),
      { role: 'user', content: userMessage },
    ];

    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelUsed,
        messages,
        temperature: 0.1,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`${provider} API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? '';
    return { rawOutput: content, modelUsed };
  }

  if (provider === 'anthropic') {
    const apiKey = params.apiKey?.trim() || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('Missing Anthropic API key. Provide one in Settings or switch to Built-in Local Engine.');
    }
    const base = (params.baseUrl?.trim() || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
    const messages = [
      ...(params.history ?? []).slice(-6),
      { role: 'user', content: userMessage },
    ];

    const res = await fetch(`${base}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelUsed,
        max_tokens: 4096,
        temperature: 0.1,
        system: systemPrompt,
        messages,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const content = data.content?.map((c) => c.text ?? '').join('\n') ?? '';
    return { rawOutput: content, modelUsed };
  }

  if (provider === 'gemini') {
    const apiKey = params.apiKey?.trim() || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('Missing Gemini API key. Provide one in Settings or switch to Built-in Local Engine.');
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelUsed)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userMessage }] }],
        generationConfig: { temperature: 0.1 },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const content = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('\n') ?? '';
    return { rawOutput: content, modelUsed };
  }

  if (provider === 'ollama') {
    const base = (params.baseUrl?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelUsed,
        stream: false,
        options: { temperature: 0.1 },
        messages: [
          { role: 'system', content: systemPrompt },
          ...(params.history ?? []).slice(-6),
          { role: 'user', content: userMessage },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Ollama API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    return { rawOutput: data.message?.content ?? '', modelUsed };
  }

  throw new Error(`Unsupported provider: ${provider}`);
}
