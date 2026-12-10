import type { ChatStreamEvent } from "../types/chat-stream";

export class ChatTransportError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ChatTransportError";
    this.status = status;
  }
}

/** UUID v4 that works outside secure contexts, where crypto.randomUUID is unavailable. */
export function createId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const EVENT_TYPES = new Set(["text", "status", "confirmation", "functional", "source", "error", "done"]);

function isChatStreamEvent(value: unknown): value is ChatStreamEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string" &&
    EVENT_TYPES.has((value as { type: string }).type)
  );
}

/** Incremental parser for `data: <JSON>\n\n` frames. */
export class SseParser {
  private buffer = "";

  push(chunk: string): ChatStreamEvent[] {
    this.buffer += chunk;
    const frames = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = frames.pop() ?? "";
    return frames.flatMap((frame) => this.parseFrame(frame));
  }

  flush(): ChatStreamEvent[] {
    const rest = this.buffer;
    this.buffer = "";
    return rest.trim() ? this.parseFrame(rest) : [];
  }

  private parseFrame(frame: string): ChatStreamEvent[] {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      throw new ChatTransportError("The server sent a malformed response.");
    }
    if (!isChatStreamEvent(parsed)) {
      throw new ChatTransportError("The server sent an unexpected response.");
    }
    return [parsed];
  }
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error.trim()) return body.error;
  } catch {
    // Not JSON; use the fallback.
  }
  return fallback;
}

export interface StreamOptions {
  conversationId: string;
  message: string;
  signal: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export function createConversationEngine(fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
  return {
    /** Streams one chat turn. Throws ChatTransportError on HTTP or stream failures. */
    async stream({ conversationId, message, signal, onEvent }: StreamOptions): Promise<void> {
      const response = await fetchImpl("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        credentials: "same-origin",
        body: JSON.stringify({ conversationId, message }),
        signal,
      });
      if (!response.ok) {
        throw new ChatTransportError(
          await readErrorMessage(response, `The request failed (HTTP ${response.status}).`),
          response.status,
        );
      }
      if (!response.body) {
        throw new ChatTransportError("The server returned an empty response.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseParser();
      let sawDone = false;
      const dispatch = (events: ChatStreamEvent[]) => {
        for (const event of events) {
          if (event.type === "done") sawDone = true;
          onEvent(event);
        }
      };

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        dispatch(parser.push(decoder.decode(value, { stream: true })));
      }
      dispatch(parser.push(decoder.decode()));
      dispatch(parser.flush());
      if (!sawDone && !signal.aborted) {
        throw new ChatTransportError("The response ended unexpectedly.");
      }
    },

    /** Sends a one-time decision for a pending Azure DevOps change. */
    async approve(conversationId: string, requestId: string, approved: boolean): Promise<void> {
      const response = await fetchImpl("/api/chat/approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ conversationId, requestId, approved }),
      });
      if (response.ok) return;
      const fallback =
        response.status === 409
          ? "This request has expired or was already decided."
          : `The decision could not be sent (HTTP ${response.status}).`;
      throw new ChatTransportError(await readErrorMessage(response, fallback), response.status);
    },
  };
}

export type ConversationEngine = ReturnType<typeof createConversationEngine>;

export const conversationEngine = createConversationEngine();
