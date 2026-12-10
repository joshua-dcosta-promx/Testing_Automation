import type {
  PickerCaseDetail,
  PickerCaseRef,
  PickerErrorCode,
  PickerPlan,
  PickerProject,
  PickerRequest,
  PickerResponse,
  PickerSuite,
} from "../types/picker";

/** Server-side limit on work item IDs per steps request. */
export const PICKER_STEPS_CHUNK = 200;

export class PickerClientError extends Error {
  readonly code: PickerErrorCode | "network";
  readonly status?: number;

  constructor(code: PickerErrorCode | "network", message: string, status?: number) {
    super(message);
    this.name = "PickerClientError";
    this.code = code;
    this.status = status;
  }
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

type ResponseFor<L extends PickerRequest["level"]> = Extract<PickerResponse, { level: L }>;

export function createPickerClient(fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
  async function request<L extends PickerRequest["level"]>(
    body: Extract<PickerRequest, { level: L }>,
    signal?: AbortSignal,
  ): Promise<ResponseFor<L>> {
    let response: Response;
    try {
      response = await fetchImpl("/api/picker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw new PickerClientError("network", "Could not reach the assistant server.");
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new PickerClientError("unexpected_response", `The picker returned an unreadable response (HTTP ${response.status}).`, response.status);
    }
    const record = payload as { ok?: unknown; level?: unknown; code?: unknown; error?: unknown; items?: unknown };
    if (!response.ok || record?.ok !== true) {
      const code = typeof record?.code === "string" ? (record.code as PickerErrorCode) : "unexpected_response";
      const message = typeof record?.error === "string" ? record.error : `The picker request failed (HTTP ${response.status}).`;
      throw new PickerClientError(code, message, response.status);
    }
    if (record.level !== body.level || !Array.isArray(record.items)) {
      throw new PickerClientError("unexpected_response", "The picker returned a response for a different request.");
    }
    return payload as ResponseFor<L>;
  }

  return {
    async listProjects(signal?: AbortSignal): Promise<PickerProject[]> {
      return (await request({ level: "projects" }, signal)).items;
    },
    async listPlans(project: string, signal?: AbortSignal): Promise<PickerPlan[]> {
      return (await request({ level: "plans", project }, signal)).items;
    },
    async listSuites(project: string, planId: number, signal?: AbortSignal): Promise<PickerSuite[]> {
      return (await request({ level: "suites", project, planId }, signal)).items;
    },
    async listCases(
      project: string,
      planId: number,
      suiteId: number,
      signal?: AbortSignal,
    ): Promise<{ items: PickerCaseRef[]; truncated: boolean; limit: number }> {
      const { items, truncated, limit } = await request({ level: "cases", project, planId, suiteId }, signal);
      return { items, truncated, limit };
    },
    /** Loads steps in sequential chunks so large selections stay within the server limit. */
    async getCaseDetails(project: string, ids: number[], signal?: AbortSignal): Promise<PickerCaseDetail[]> {
      const details: PickerCaseDetail[] = [];
      for (let start = 0; start < ids.length; start += PICKER_STEPS_CHUNK) {
        const chunk = ids.slice(start, start + PICKER_STEPS_CHUNK);
        details.push(...(await request({ level: "steps", project, ids: chunk }, signal)).items);
      }
      return details;
    },
  };
}

export type PickerClient = ReturnType<typeof createPickerClient>;

export const pickerClient = createPickerClient();
