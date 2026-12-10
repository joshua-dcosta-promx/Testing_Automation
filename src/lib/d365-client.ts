import type {
  D365CaseInput,
  D365ErrorCode,
  D365GenerateResponse,
  D365RunEvent,
  D365Script,
} from "../types/d365";
import type { PickerCaseDetail } from "../types/picker";

export class D365ClientError extends Error {
  readonly code: D365ErrorCode | "network" | "unexpected_response";
  readonly status?: number;

  constructor(code: D365ClientError["code"], message: string, status?: number) {
    super(message);
    this.name = "D365ClientError";
    this.code = code;
    this.status = status;
  }
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const RUN_EVENT_TYPES = new Set(["status", "case_start", "action", "case_end", "summary", "error", "done"]);

/** Maps picked Azure DevOps cases to generation input; shared-step references keep their text only. */
export function toCaseInputs(cases: readonly PickerCaseDetail[]): D365CaseInput[] {
  return cases
    .filter((testCase) => testCase.error === null && testCase.steps.length > 0)
    .map((testCase) => ({
      id: testCase.id,
      title: testCase.title,
      revision: testCase.revision,
      steps: testCase.steps.map((step) => ({ index: step.index, action: step.action, expected: step.expected })),
      warnings: [...testCase.warnings],
    }));
}

async function readError(response: Response, fallback: string): Promise<D365ClientError> {
  try {
    const record = (await response.json()) as { code?: unknown; error?: unknown };
    const code = typeof record?.code === "string" ? (record.code as D365ErrorCode) : "unexpected_response";
    const message = typeof record?.error === "string" ? record.error : `${fallback} (HTTP ${response.status}).`;
    return new D365ClientError(code, message, response.status);
  } catch {
    return new D365ClientError("unexpected_response", `${fallback} (HTTP ${response.status}).`, response.status);
  }
}

async function post(fetchImpl: FetchLike, url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new D365ClientError("network", "Could not reach the assistant server.");
  }
}

function parseRunEvent(data: string): D365RunEvent {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    throw new D365ClientError("unexpected_response", "The run stream contained an unreadable event.");
  }
  const type = (value as { type?: unknown })?.type;
  if (typeof type !== "string" || !RUN_EVENT_TYPES.has(type)) {
    throw new D365ClientError("unexpected_response", "The run stream contained an unknown event.");
  }
  return value as D365RunEvent;
}

export function createD365Client(fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
  return {
    async generate(cases: D365CaseInput[], signal?: AbortSignal): Promise<D365GenerateResponse> {
      const response = await post(fetchImpl, "/api/d365/scripts", { cases }, signal);
      if (!response.ok) throw await readError(response, "Script generation failed");
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new D365ClientError("unexpected_response", "Script generation returned an unreadable response.");
      }
      const record = payload as Partial<D365GenerateResponse>;
      if (record?.ok !== true || !Array.isArray(record.scripts) || !Array.isArray(record.failures)) {
        throw new D365ClientError("unexpected_response", "Script generation returned an unexpected response.");
      }
      return record as D365GenerateResponse;
    },

    /** Starts an approved run and reports each streamed event; resolves when the stream ends. */
    async run(scripts: D365Script[], onEvent: (event: D365RunEvent) => void, signal?: AbortSignal): Promise<void> {
      const response = await post(fetchImpl, "/api/d365/run", { approved: true, scripts }, signal);
      if (!response.ok) throw await readError(response, "The test run could not start");
      if (!response.body) throw new D365ClientError("unexpected_response", "The test run returned no stream.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawDone = false;
      for (;;) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) {
            const event = parseRunEvent(data);
            if (event.type === "done") sawDone = true;
            onEvent(event);
          }
          boundary = buffer.indexOf("\n\n");
        }
        if (done) break;
      }
      if (!sawDone) {
        throw new D365ClientError("unexpected_response", "The connection to the test run ended unexpectedly.");
      }
    },
  };
}

export type D365Client = ReturnType<typeof createD365Client>;

export const d365Client = createD365Client();
