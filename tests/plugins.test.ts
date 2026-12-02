import { describe, expect, it, vi } from 'vitest';
import { runChatAssistant } from '../src/core/chat.js';
import { createPluginRegistry } from '../src/core/plugins/index.js';

const example = { id: 'echo', description: 'Echo input', usage: '/plugin echo text', run: (input: string) => input };

describe('assistant plugins', () => {
  it('lists and executes a built-in plugin without contacting the chosen model', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const list = await runChatAssistant({ prompt: '/plugins', provider: 'openai' });
      expect(list.content).toContain('text-stats');
      const result = await runChatAssistant({ prompt: '/plugin text-stats Hello 🌍\nSecond line', provider: 'openai' });
      expect(result).toMatchObject({ provider: 'local', model: 'plugin:text-stats' });
      expect(result.content).toContain('Words: 4');
      expect(result.content).toContain('Characters (including spaces): 19');
      expect(result.content).toContain('Lines: 2');
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it('supports developer-defined synchronous and asynchronous plugins', async () => {
    const registry = createPluginRegistry([example, { ...example, id: 'async', run: async (text) => text.toUpperCase() }]);
    expect(registry.list().map((p) => p.id)).toEqual(['echo', 'async']);
    expect(await registry.execute('/plugin async hello')).toEqual({ plugin: 'async', content: 'HELLO' });
    expect(await registry.execute('normal chat')).toBeNull();
  });

  it('validates registrations and handles unknown or incomplete commands', async () => {
    expect(() => createPluginRegistry([example, example])).toThrow(/duplicate/i);
    expect(() => createPluginRegistry([{ ...example, id: '../bad' }])).toThrow(/invalid/i);
    const registry = createPluginRegistry([example]);
    expect((await registry.execute('/plugin missing hi'))?.content).toContain('Unknown plugin');
    expect((await registry.execute('/plugin echo'))?.content).toContain('Usage');
    expect((await registry.execute('/plugin'))?.content).toContain('/plugins');
  });

  it('rejects empty and excessive plugin output', async () => {
    const empty = createPluginRegistry([{ ...example, run: () => '' }]);
    await expect(empty.execute('/plugin echo x')).rejects.toThrow(/empty/);
    const large = createPluginRegistry([{ ...example, run: () => 'x'.repeat(24_001) }]);
    await expect(large.execute('/plugin echo x')).rejects.toThrow(/too much/);
  });
});
