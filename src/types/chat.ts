import type { ChatSource, FunctionalTestCase } from "./chat-stream";

export type TestCase = FunctionalTestCase;

export type ConfirmationState = "pending" | "submitting" | "approved" | "denied" | "expired" | "failed";

/** A drafted set of test cases. Edits and rejection only change local state. */
export interface FunctionalPayload {
  kind: "functional";
  answer: string;
  storyIds: string[];
  cases: TestCase[];
  selectedIds: string[];
  decision: "open" | "rejected" | "submitted";
  error?: string;
}

/** A pending Azure DevOps change that needs an explicit, one-time decision. */
export interface ConfirmationPayload {
  kind: "confirmation";
  requestId: string;
  toolTitle: string;
  description: string;
  details?: string[];
  state: ConfirmationState;
  error?: string;
}

export interface NoticePayload {
  kind: "notice";
  tone: "error" | "info";
  message: string;
}

export type AssistantPayload = FunctionalPayload | ConfirmationPayload | NoticePayload;

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
  payloads: AssistantPayload[];
  status?: string;
  source?: ChatSource;
  pending?: boolean;
  interrupted?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface Flow {
  id: "sanity" | "functional" | "regression" | "manual" | "storyboard" | "report";
  label: string;
  description: string;
  example: string;
}
