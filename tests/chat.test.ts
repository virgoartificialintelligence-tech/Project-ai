import { afterEach, describe, expect, it, vi } from 'vitest';
import { runChatAssistant } from '../src/core/chat.js';

function mockFetch(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
    JSON.stringify(body),
    { status, headers: { 'Content-Type': 'application/json' } },
  ));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('general-purpose assistant chat', () => {
  it('answers non-coding questions through the selected provider without creating workspace files', async () => {
    const fetchMock = mockFetch({
      choices: [{ message: { content: 'Paris is the capital of France.' } }],
    });

    const response = await runChatAssistant({
      prompt: 'What is the capital of France?',
      provider: 'openai',
      model: 'gpt-test',
      apiKey: 'test-key',
      history: [
        { role: 'user', content: 'I am studying geography.' },
        { role: 'assistant', content: 'Happy to help.' },
      ],
    });

    expect(response).toMatchObject({
      content: 'Paris is the capital of France.',
      provider: 'openai',
      model: 'gpt-test',
    });
    expect(response.durationMs).toBeGreaterThanOrEqual(0);
    expect(response).not.toHaveProperty('files');

    const request = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(request.messages[0].content).toMatch(/general-purpose AI assistant/i);
    expect(request.messages[0].content).not.toContain('ONLY outputs code');
    expect(request.messages).toHaveLength(4);
    expect(request.messages[1]).toEqual({ role: 'user', content: 'I am studying geography.' });
    expect(request.messages[2]).toEqual({ role: 'assistant', content: 'Happy to help.' });
    expect(request.messages[3]).toEqual({ role: 'user', content: 'What is the capital of France?' });
    expect(request.temperature).toBe(0.7);
  });

  it('maps assistant history to Gemini model turns', async () => {
    const fetchMock = mockFetch({
      candidates: [{ content: { parts: [{ text: 'The answer is 42.' }] } }],
    });

    const response = await runChatAssistant({
      prompt: 'What is the answer?',
      provider: 'gemini',
      model: 'gemini-test',
      apiKey: 'test-key',
      history: [
        { role: 'user', content: 'Let us solve this.' },
        { role: 'assistant', content: 'Sure, what is the question?' },
      ],
    });

    expect(response.content).toBe('The answer is 42.');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('gemini-test:generateContent');
    const request = JSON.parse(String(init?.body));
    expect(request.contents).toEqual([
      { role: 'user', parts: [{ text: 'Let us solve this.' }] },
      { role: 'model', parts: [{ text: 'Sure, what is the question?' }] },
      { role: 'user', parts: [{ text: 'What is the answer?' }] },
    ]);
    expect(request.systemInstruction.parts[0].text).toMatch(/general-purpose AI assistant/i);
  });

  it('answers chat offline with the built-in responder when no provider is configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const greeting = await runChatAssistant({ prompt: 'Hello', provider: 'local' });
    expect(greeting.content).toMatch(/built-in assistant/i);
    expect(greeting.model).toBe('offline-responder-v1');

    const maths = await runChatAssistant({ prompt: 'what is 12 * (3 + 4)?', provider: 'local' });
    expect(maths.content).toContain('**84**');

    // The default provider is `local`, so an unconfigured install must not throw.
    const defaulted = await runChatAssistant({ prompt: '18% of 250' });
    expect(defaulted.provider).toBe('local');
    expect(defaulted.content).toContain('**45**');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says plainly when a question needs a real model instead of inventing an answer', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await runChatAssistant({ prompt: 'What is the capital of France?', provider: 'local' });
    expect(response.content).toMatch(/cannot answer that one/i);
    expect(response.content).toMatch(/free/i);
    // No invented answer, and no network request dressed up as one.
    expect(response.content).not.toMatch(/paris/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers general chat through the keyless free provider without any key', async () => {
    const fetchMock = mockFetch({ choices: [{ message: { content: 'Hello from the free endpoint.' } }] });

    const response = await runChatAssistant({
      prompt: 'Explain recursion briefly.',
      provider: 'free',
      history: [{ role: 'user', content: 'I am learning to program.' }],
    });

    expect(response.content).toBe('Hello from the free endpoint.');
    expect(response.provider).toBe('free');

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://text.pollinations.ai/openai');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    const request = JSON.parse(String(init?.body));
    expect(request.model).toBe('openai');
    expect(request.messages[0].content).toMatch(/general-purpose AI assistant/i);
    expect(request.messages.at(-1)).toEqual({ role: 'user', content: 'Explain recursion briefly.' });
  });

  it('turns a free-endpoint rate limit into an actionable message', async () => {
    mockFetch({ error: 'one request at a time' }, 402);

    await expect(runChatAssistant({ prompt: 'Hello', provider: 'free' }))
      .rejects.toThrow(/shared rate limit/i);
  });

  it('reports an unreachable free endpoint clearly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    await expect(runChatAssistant({ prompt: 'Hello', provider: 'free' }))
      .rejects.toThrow(/could not reach the free chat endpoint/i);
  });

  it('rejects empty or oversized messages before contacting a provider', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(runChatAssistant({ prompt: '   ', provider: 'openai', apiKey: 'test-key' }))
      .rejects.toThrow(/message cannot be empty/i);
    await expect(runChatAssistant({ prompt: 'x'.repeat(24_001), provider: 'openai', apiKey: 'test-key' }))
      .rejects.toThrow(/24KB limit/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a missing provider key clearly', async () => {
    await expect(runChatAssistant({ prompt: 'Hello', provider: 'openai', apiKey: '' }))
      .rejects.toThrow(/missing API key for openai/i);
  });
});
