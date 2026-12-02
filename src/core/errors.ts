/**
 * Typed request errors so HTTP layers can distinguish caller mistakes (400)
 * from upstream provider failures (502) instead of mapping everything to 502.
 */
export class RequestError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
  }
}

export class ProviderError extends Error {
  readonly status = 502;

  constructor(message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function statusForError(error: unknown, fallback = 500): number {
  if (error instanceof RequestError) return error.status;
  if (error instanceof ProviderError) return 502;
  return fallback;
}

export function messageForError(error: unknown, fallback = 'Unexpected server error'): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}
