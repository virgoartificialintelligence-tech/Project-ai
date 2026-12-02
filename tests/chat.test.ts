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

  it('explains that the built-in coding engine cannot answer general chat', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(runChatAssistant({ prompt: 'Tell me a joke.', provider: 'local' }))
      .rejects.toThrow(/built-in local engine.*code-only synthesizer/i);
    expect(fetchMock).not.toHaveBeenCalled();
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
