import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerOffline } from '../src/core/offlineChat.js';
import { parseChatRequest, PROVIDER_TYPES } from '../src/core/validation.js';
import { DEFAULT_MODELS } from '../src/core/providers.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('offline chat responder', () => {
  it('evaluates arithmetic with precedence, unary minus and functions', () => {
    expect(answerOffline({ prompt: 'what is 12 * (3 + 4)?' }).content).toContain('**84**');
    expect(answerOffline({ prompt: '2^3^2' }).content).toContain('**512**');
    expect(answerOffline({ prompt: 'sqrt(144) + abs(-5)' }).content).toContain('**17**');
    expect(answerOffline({ prompt: '-3 + 10 / 4' }).content).toContain('**-0.5**');
    expect(answerOffline({ prompt: '18% of 250' }).content).toContain('**45**');
  });

  it('never evaluates arbitrary code or accepts nonsense as maths', () => {
    const injection = answerOffline({ prompt: 'what is process.exit(1)' });
    expect(injection.intent).not.toBe('offline:math');
    // Division by zero is refused rather than reported as Infinity.
    expect(answerOffline({ prompt: '1 / 0' }).intent).not.toBe('offline:math');
  });

  it('converts units and temperatures exactly', () => {
    expect(answerOffline({ prompt: '12 km to miles' }).content).toContain('7.4564543068');
    expect(answerOffline({ prompt: '98.6 f to c' }).content).toContain('**37 °C**');
    expect(answerOffline({ prompt: '0 c to f' }).content).toContain('**32 °F**');
    expect(answerOffline({ prompt: '2 hours to minutes' }).content).toContain('**120 min**');
    // Mismatched dimensions are not converted.
    expect(answerOffline({ prompt: '5 kg to miles' }).intent).not.toBe('offline:convert');
  });

  it('reads the local clock and transforms text', () => {
    expect(answerOffline({ prompt: 'what time is it' }).content).toMatch(/this device/i);
    expect(
      answerOffline({ prompt: 'how many words in "the quick brown fox jumps over the lazy dog"' }).content
    ).toContain('**9 words**');
    expect(answerOffline({ prompt: 'reverse "hello world"' }).content).toContain('dlrow olleh');
    expect(answerOffline({ prompt: 'is "racecar" a palindrome' }).content).toMatch(/^Yes/);
    expect(answerOffline({ prompt: 'is "runner" a palindrome' }).content).toMatch(/^No/);
  });

  it('walks through pasted code using real static analysis', () => {
    const code = ['function add(a: number, b: number) {', '  if (a > 0) {', '    return a + b;', '  }', '  return b;', '}'].join(
      '\n'
    );
    const result = answerOffline({ prompt: `Explain this:\n\`\`\`ts\n${code}\n\`\`\`` });
    expect(result.intent).toBe('offline:code');
    expect(result.content).toContain('add(a: number, b: number)');
    expect(result.content).toContain('Detected language: **typescript**');
  });

  it('explains stable technical topics and can expand on a follow-up', () => {
    const first = answerOffline({ prompt: 'Explain how solar panels work in simple terms' });
    expect(first.intent).toBe('offline:knowledge:solar');
    expect(first.content).toContain('photovoltaic');

    const followUp = answerOffline({
      prompt: 'tell me more',
      history: [
        { role: 'user', content: 'Explain how solar panels work in simple terms' },
        { role: 'assistant', content: first.content },
      ],
    });
    expect(followUp.intent).toBe('offline:knowledge:solar');
  });

  it('refuses questions it cannot answer instead of inventing facts', () => {
    const result = answerOffline({ prompt: 'What is the capital of France?' });
    expect(result.content).toMatch(/cannot answer that one/i);
    expect(result.content).not.toMatch(/paris/i);
    expect(result.content).toMatch(/free/i);
  });

  it('routes coding questions to the offline coding engine rather than guessing', () => {
    const result = answerOffline({ prompt: 'How do I center a div?' });
    expect(result.intent).toBe('offline:coding-question');
    expect(result.content).toMatch(/built-in engine runs offline/i);
  });

  it('keeps creative requests out of the coding path', () => {
    const result = answerOffline({ prompt: 'Write a poem about the sea' });
    expect(result.intent).toBe('offline:capabilities');
  });
});

describe('free provider wiring', () => {
  it('is a valid provider with a default model and no key requirement', () => {
    expect(PROVIDER_TYPES).toContain('free');
    expect(DEFAULT_MODELS.free).toBe('openai');

    const parsed = parseChatRequest({ prompt: 'hello', provider: 'free' });
    expect(parsed.provider).toBe('free');
    expect(parsed.apiKey).toBeUndefined();
  });
});
