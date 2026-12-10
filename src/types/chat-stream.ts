export type ChatSource = "azure-devops" | "assistant";

export type TestCaseStatus = "pending" | "approved" | "rejected" | "edited";

/** A drafted test case. Drafts are not created in Azure DevOps. */
export interface FunctionalTestCase {
  id: string;
  title: string;
  steps: string[];
  expected: string;
  preconditions?: string;
  priority: 1 | 2 | 3 | 4;
  storyReference: string;
  status: TestCaseStatus;
}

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
  | { type: "functional"; answer: string; storyIds: string[]; cases: FunctionalTestCase[] }
  | { type: "source"; source: ChatSource }
  | { type: "error"; message: string }
  | { type: "done" };
