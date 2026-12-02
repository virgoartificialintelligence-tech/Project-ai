/**
 * localStorage helpers that cannot throw.
 *
 * Storage access fails in ways that are easy to miss: corrupted JSON from an older
 * build, private/incognito mode where `setItem` throws QuotaExceededError, and
 * disabled-cookie configurations where even reading throws SecurityError. An
 * unguarded `JSON.parse` on mount would white-screen the app before the
 * ErrorBoundary existed; these helpers degrade instead.
 */

export function safeGetItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetItem(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    // Quota exceeded or storage disabled: the caller keeps working in memory.
    return false;
  }
}

export function safeRemoveItem(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // nothing to do
  }
}

/** Parses stored JSON, returning null instead of throwing on corrupt data. */
export function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

/** Reads and parses a key in one step. */
export function safeReadJson<T>(key: string): T | null {
  return safeParseJson<T>(safeGetItem(key));
}
