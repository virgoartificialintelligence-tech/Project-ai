/** Trusted, source-registered plugins. Plugins execute in the app process, not a sandbox. */
export interface AssistantPlugin {
  /** Lowercase command name, for example `text-stats`. */
  id: string;
  description: string;
  usage: string;
  run(input: string): string | Promise<string>;
}

export interface PluginResult {
  plugin: string;
  content: string;
}

export function createPluginRegistry(plugins: readonly AssistantPlugin[]) {
  const entries = new Map<string, AssistantPlugin>();
  for (const plugin of plugins) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(plugin.id)) throw new Error(`Invalid plugin id: ${plugin.id}`);
    if (entries.has(plugin.id)) throw new Error(`Duplicate plugin id: ${plugin.id}`);
    if (!plugin.description.trim() || !plugin.usage.trim() || typeof plugin.run !== 'function') {
      throw new Error(`Invalid plugin definition: ${plugin.id}`);
    }
    entries.set(plugin.id, plugin);
  }

  return {
    list: () => Array.from(entries.values(), ({ id, description, usage }) => ({ id, description, usage })),
    async execute(prompt: string): Promise<PluginResult | null> {
      if (/^\/plugins\s*$/i.test(prompt)) {
        const lines = Array.from(entries.values(), (p) => `- **${p.id}**: ${p.description} Usage: \`${p.usage}\``);
        return { plugin: 'directory', content: `Available plugins (run explicitly; no model required):\n${lines.join('\n') || 'No plugins registered.'}` };
      }
      const match = /^\/plugin(?:\s+([^\s]+))?(?:\s+([\s\S]*))?\s*$/i.exec(prompt);
      if (!match) return null;
      const id = match[1]?.toLowerCase();
      if (!id) return { plugin: 'directory', content: 'Use `/plugins` to see available plugins, then `/plugin <name> <input>` to run one.' };
      const plugin = entries.get(id);
      if (!plugin) return { plugin: 'directory', content: `Unknown plugin: ${id}. Use /plugins to see available plugins.` };
      const input = match[2]?.trim() ?? '';
      if (!input) return { plugin: id, content: `Please provide input. Usage: ${plugin.usage}` };
      const content = await plugin.run(input);
      if (typeof content !== 'string' || !content.trim()) throw new Error(`Plugin ${id} returned an empty or invalid result.`);
      if (content.length > 24_000) throw new Error(`Plugin ${id} returned too much output.`);
      return { plugin: id, content };
    },
  };
}

const textStats: AssistantPlugin = {
  id: 'text-stats',
  description: 'Count words, characters, and lines in text.',
  usage: '/plugin text-stats Your text here',
  run(input) {
    const words = input.match(/\S+/g)?.length ?? 0;
    const characters = Array.from(input).length;
    const lines = input.split(/\r\n|\r|\n/).length;
    return `Text statistics:\n- Words: ${words}\n- Characters (including spaces): ${characters}\n- Lines: ${lines}`;
  },
};

/** Add reviewed, bundled plugin definitions here; never load user-supplied code. */
export const assistantPlugins = createPluginRegistry([textStats]);
