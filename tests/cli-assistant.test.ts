import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

function cli(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  });
}

describe('all-round assistant CLI', () => {
  it('defaults to general chat', () => {
    const result = cli('what is 18% of 250');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('45');
    expect(result.stdout).not.toContain('ERR_CODE_ONLY');
  });

  it('keeps the coding guardrail in explicit coding modes', () => {
    const result = cli('--mode', 'generate', 'Tell me a joke about the weather');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('ERR_CODE_ONLY');
  });

  it('does not silently accept --write in chat', () => {
    const result = cli('--write', 'hello');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--write requires a coding --mode');
  });
});
