export type ChatSource = "azure-devops" | "assistant";

/** Server-sent events emitted by POST /api/chat. */
export type ChatStreamEvent =
  | { type: "text"; text: string }
  | { type: "status"; status: string }
  | {
      type: "confirmation";
      requestId: string;
      toolTitle: string;
      description: string;
      details?: string[];
    }
  | { type: "source"; source: ChatSource }
  | { type: "error"; message: string }
  | { type: "done" };
