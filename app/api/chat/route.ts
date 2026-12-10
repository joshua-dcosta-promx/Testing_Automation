import { randomUUID } from "node:crypto";
import { runChatTurn, toUserFacingMessage } from "@/lib/ai/copilot-session";
import {
  CHAT_BODY_LIMIT_BYTES,
  HttpError,
  assertSameOrigin,
  buildOwnerCookie,
  httpErrorResponse,
  jsonResponse,
  parseChatRequest,
  readJsonBody,
  readOwnerId,
} from "@/lib/http/request-guards";
import { SSE_HEADERS, encodeSseEvent } from "@/lib/http/sse";
import type { ChatStreamEvent } from "@/types/chat-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  let conversationId: string;
  let message: string;
  try {
    assertSameOrigin(request);
    ({ conversationId, message } = parseChatRequest(
      await readJsonBody(request, CHAT_BODY_LIMIT_BYTES),
    ));
  } catch (error) {
    if (error instanceof HttpError) return httpErrorResponse(error);
    console.error("[api/chat] request validation failed", error);
    return jsonResponse({ ok: false, error: "Invalid request." }, 400);
  }

  const existingOwnerId = readOwnerId(request);
  const ownerId = existingOwnerId ?? randomUUID();

  const abortController = new AbortController();
  const abort = () => abortController.abort();
  if (request.signal.aborted) abort();
  request.signal.addEventListener("abort", abort, { once: true });

  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: ChatStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encodeSseEvent(event));
        } catch {
          closed = true;
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      };

      runChatTurn({ ownerId, conversationId, message, signal: abortController.signal, emit })
        .catch((error: unknown) => {
          if (!abortController.signal.aborted) {
            emit({ type: "error", message: toUserFacingMessage(error) });
          }
        })
        .finally(() => {
          request.signal.removeEventListener("abort", abort);
          emit({ type: "done" });
          close();
        });
    },
    cancel() {
      closed = true;
      abort();
    },
  });

  const headers = new Headers(SSE_HEADERS);
  if (!existingOwnerId) {
    headers.append("Set-Cookie", buildOwnerCookie(ownerId));
  }
  return new Response(stream, { status: 200, headers });
}
