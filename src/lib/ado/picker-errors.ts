import type { PickerErrorCode } from "../../types/picker";

const STATUS_BY_CODE: Record<PickerErrorCode, number> = {
  invalid_request: 400,
  not_configured: 503,
  timeout: 504,
  upstream_error: 502,
  unexpected_response: 502,
  unsafe_server: 503,
  unavailable: 503,
};

export class PickerError extends Error {
  readonly code: PickerErrorCode;
  readonly status: number;

  constructor(code: PickerErrorCode, message: string) {
    super(message);
    this.name = "PickerError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
  }
}

const UPSTREAM_MESSAGE_LIMIT = 300;

export function clipUpstreamMessage(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > UPSTREAM_MESSAGE_LIMIT ? `${single.slice(0, UPSTREAM_MESSAGE_LIMIT - 1)}…` : single;
}
