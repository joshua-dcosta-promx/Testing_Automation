export const OWNER_COOKIE_NAME = "dta_owner";
export const OWNER_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
export const CHAT_BODY_LIMIT_BYTES = 16_384;
export const APPROVAL_BODY_LIMIT_BYTES = 4_096;
export const MESSAGE_MAX_LENGTH = 6_000;

const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9-]{16,80}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

export function httpErrorResponse(error: HttpError): Response {
  return jsonResponse({ ok: false, error: error.message }, error.status);
}

function hostnameOf(host: string): string {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return "";
  }
}

/**
 * Rejects requests whose Origin header does not match the Host the request
 * was sent to. Outside production, loopback origins are allowed for loopback
 * hosts regardless of port.
 */
export function assertSameOrigin(request: Request, nodeEnv = process.env.NODE_ENV): void {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) {
    throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
  if (originUrl.host.toLowerCase() === host.toLowerCase()) {
    return;
  }
  if (
    nodeEnv !== "production" &&
    LOOPBACK_HOSTNAMES.has(originUrl.hostname.toLowerCase()) &&
    LOOPBACK_HOSTNAMES.has(hostnameOf(host).toLowerCase())
  ) {
    return;
  }
  throw new HttpError(403, "Cross-origin requests are not allowed.");
}

/** Reads and parses a JSON body without buffering more than `limitBytes`. */
export async function readJsonBody(request: Request, limitBytes: number): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(\s*;|$)/i.test(contentType)) {
    throw new HttpError(415, "Content-Type must be application/json.");
  }
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > limitBytes) {
    throw new HttpError(413, "Request body is too large.");
  }
  if (!request.body) {
    throw new HttpError(400, "Request body is required.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limitBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "Request body is too large.");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

function asRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

export function isValidConversationId(value: unknown): value is string {
  return typeof value === "string" && CONVERSATION_ID_PATTERN.test(value);
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export interface ChatRequestBody {
  conversationId: string;
  message: string;
}

export function parseChatRequest(body: unknown): ChatRequestBody {
  const record = asRecord(body);
  if (!isValidConversationId(record.conversationId)) {
    throw new HttpError(400, "conversationId must be 16-80 letters, digits or hyphens.");
  }
  if (typeof record.message !== "string") {
    throw new HttpError(400, "message must be a string.");
  }
  const message = record.message.trim();
  if (message.length < 1 || message.length > MESSAGE_MAX_LENGTH) {
    throw new HttpError(400, `message must be 1-${MESSAGE_MAX_LENGTH} characters.`);
  }
  return { conversationId: record.conversationId, message };
}

export interface ApprovalRequestBody {
  conversationId: string;
  requestId: string;
  approved: boolean;
}

export function parseApprovalRequest(body: unknown): ApprovalRequestBody {
  const record = asRecord(body);
  if (!isValidConversationId(record.conversationId)) {
    throw new HttpError(400, "conversationId must be 16-80 letters, digits or hyphens.");
  }
  if (!isValidUuid(record.requestId)) {
    throw new HttpError(400, "requestId is invalid.");
  }
  if (typeof record.approved !== "boolean") {
    throw new HttpError(400, "approved must be a boolean.");
  }
  return {
    conversationId: record.conversationId,
    requestId: record.requestId,
    approved: record.approved,
  };
}

export function readOwnerId(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== OWNER_COOKIE_NAME) continue;
    const value = part.slice(separator + 1).trim();
    return isValidUuid(value) ? value.toLowerCase() : null;
  }
  return null;
}

export function buildOwnerCookie(ownerId: string, nodeEnv = process.env.NODE_ENV): string {
  const attributes = [
    `${OWNER_COOKIE_NAME}=${ownerId}`,
    "Path=/",
    `Max-Age=${OWNER_COOKIE_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (nodeEnv === "production") {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}
