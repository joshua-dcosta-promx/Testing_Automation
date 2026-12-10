import type { ChatStreamEvent } from "../types/chat-stream";
import type { AssistantPayload, ChatMessage, ConfirmationPayload } from "../types/chat";

/** Applies one server event to the assistant message it belongs to. */
export function applyStreamEvent(message: ChatMessage, event: ChatStreamEvent): ChatMessage {
  switch (event.type) {
    case "text":
      return { ...message, text: message.text + event.text, status: undefined };
    case "status":
      return { ...message, status: event.status };
    case "confirmation":
      return {
        ...message,
        status: undefined,
        payloads: [
          ...message.payloads,
          {
            kind: "confirmation",
            requestId: event.requestId,
            toolTitle: event.toolTitle,
            description: event.description,
            ...(event.details ? { details: event.details } : {}),
            state: "pending",
          },
        ],
      };
    case "functional":
      return {
        ...message,
        status: undefined,
        payloads: [
          ...message.payloads,
          {
            kind: "functional",
            answer: event.answer,
            storyIds: event.storyIds,
            cases: event.cases,
            selectedIds: event.cases.map((testCase) => testCase.id),
            decision: "open",
          },
        ],
      };
    case "source":
      return { ...message, source: event.source };
    case "error":
      return {
        ...message,
        status: undefined,
        payloads: [...message.payloads, { kind: "notice", tone: "error", message: event.message }],
      };
    case "done":
      return finalizeMessage(message);
  }
}

/** Ends a turn: clears progress and expires approvals that can no longer be decided. */
export function finalizeMessage(message: ChatMessage, options: { interrupted?: boolean } = {}): ChatMessage {
  if (!message.pending) return message;
  const interrupted = options.interrupted === true;
  const payloads: AssistantPayload[] = message.payloads.map((payload) =>
    payload.kind === "confirmation" && payload.state === "pending" ? { ...payload, state: "expired" } : payload,
  );
  if (!interrupted && !message.text.trim() && payloads.length === 0) {
    payloads.push({ kind: "notice", tone: "info", message: "The assistant returned no response." });
  }
  return { ...message, pending: false, status: undefined, interrupted: interrupted || undefined, payloads };
}

export function updateConfirmation(
  message: ChatMessage,
  requestId: string,
  patch: Partial<Pick<ConfirmationPayload, "state" | "error">>,
): ChatMessage {
  return {
    ...message,
    payloads: message.payloads.map((payload) =>
      payload.kind === "confirmation" && payload.requestId === requestId ? { ...payload, ...patch } : payload,
    ),
  };
}

export function updatePayload(
  message: ChatMessage,
  index: number,
  update: (payload: AssistantPayload) => AssistantPayload,
): ChatMessage {
  return {
    ...message,
    payloads: message.payloads.map((payload, i) => (i === index ? update(payload) : payload)),
  };
}
