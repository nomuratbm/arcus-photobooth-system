export type ComposeErrorCode = 'ASSET_MISSING' | 'INTERNAL';

/**
 * Error thrown by the compose module. `code` matches the WebSocket error codes
 * in shared/contracts.md, so the handler can forward it to the kiosk as is.
 */
export class ComposeError extends Error {
  readonly code: ComposeErrorCode;

  constructor(code: ComposeErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ComposeError';
    this.code = code;
  }
}

export function isComposeError(err: unknown): err is ComposeError {
  return err instanceof ComposeError;
}
