import type { ChatStreamEvent } from "../../types/chat-stream";

const encoder = new TextEncoder();

export function encodeSseEvent(event: ChatStreamEvent): Uint8Array {
  return encodeSseData(event);
}

export function encodeSseData(event: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
}

export const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-store, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};
