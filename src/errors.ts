import type { ApiErrorCode } from "./types.js"

/** Codes raised by the SDK itself, on top of the API's own codes. */
export type ClientErrorCode =
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "BAD_RESPONSE"
  | "ORDER_REJECTED"
  | "INSUFFICIENT_BALANCE"
  | "TX_FAILED"
  | "WRONG_CHAIN"
  | "NO_ACCOUNT"

export type VibeKastErrorCode = ApiErrorCode | ClientErrorCode

export class VibeKastError extends Error {
  override readonly name = "VibeKastError"
  readonly code: VibeKastErrorCode
  /** HTTP status for API errors, otherwise null. */
  readonly status: number | null

  constructor(code: VibeKastErrorCode, message: string, status: number | null = null, options?: { cause?: unknown }) {
    super(message, options)
    this.code = code
    this.status = status
  }
}

export function isVibeKastError(err: unknown, code?: VibeKastErrorCode): err is VibeKastError {
  return err instanceof VibeKastError && (code === undefined || err.code === code)
}
