import { randomUUID } from "node:crypto";
import { getPickerClient } from "@/lib/ado/picker-mcp-client";
import { readPickerSettings } from "@/lib/ado/picker-config";
import { PickerError } from "@/lib/ado/picker-errors";
import { PICKER_BODY_LIMIT_BYTES, parsePickerRequest } from "@/lib/ado/picker-request";
import { getCaseDetails, listCases, listPlans, listProjects, listSuites } from "@/lib/ado/picker-service";
import { ConfigurationError } from "@/lib/ai/mcp-config";
import { KeyedSerialQueue } from "@/lib/ai/request-queue";
import {
  HttpError,
  assertSameOrigin,
  buildOwnerCookie,
  jsonResponse,
  readJsonBody,
  readOwnerId,
} from "@/lib/http/request-guards";
import type { PickerErrorResponse, PickerRequest, PickerResponse } from "@/types/picker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One queue key: the picker uses a single process-wide ADO sign-in, so calls
// run one at a time and parallel requests cannot start parallel sign-ins.
const PICKER_QUEUE_KEY = "ado-picker";
const globalQueue = globalThis as typeof globalThis & { __adoPickerQueue?: KeyedSerialQueue };
const queue = (globalQueue.__adoPickerQueue ??= new KeyedSerialQueue());

async function handle(request: PickerRequest, signal: AbortSignal): Promise<PickerResponse> {
  const settings = readPickerSettings();
  const client = getPickerClient(settings);
  switch (request.level) {
    case "projects":
      return { ok: true, level: "projects", items: await listProjects(client, signal) };
    case "plans":
      return { ok: true, level: "plans", items: await listPlans(client, request.project, signal) };
    case "suites":
      return { ok: true, level: "suites", items: await listSuites(client, request.project, request.planId, signal) };
    case "cases": {
      const listing = await listCases(
        client,
        request.project,
        request.planId,
        request.suiteId,
        settings.maxCasesPerSuite,
        signal,
      );
      return { ok: true, level: "cases", ...listing };
    }
    case "steps":
      return { ok: true, level: "steps", items: await getCaseDetails(client, request.project, request.ids, signal) };
  }
}

function errorBody(code: PickerErrorResponse["code"], error: string): PickerErrorResponse {
  return { ok: false, code, error };
}

export async function POST(request: Request): Promise<Response> {
  const headers = new Headers();
  if (!readOwnerId(request)) headers.append("Set-Cookie", buildOwnerCookie(randomUUID()));

  try {
    assertSameOrigin(request);
    const pickerRequest = parsePickerRequest(await readJsonBody(request, PICKER_BODY_LIMIT_BYTES));
    const result = await queue.run(PICKER_QUEUE_KEY, () => {
      if (request.signal.aborted) throw new PickerError("unavailable", "The request was cancelled.");
      return handle(pickerRequest, request.signal);
    });
    return jsonResponse(result, 200, headers);
  } catch (error) {
    if (error instanceof PickerError) {
      return jsonResponse(errorBody(error.code, error.message), error.status, headers);
    }
    if (error instanceof ConfigurationError) {
      return jsonResponse(errorBody("not_configured", error.message), 503, headers);
    }
    if (error instanceof HttpError) {
      return jsonResponse(errorBody("invalid_request", error.message), error.status, headers);
    }
    console.error("[api/picker] unexpected failure", error instanceof Error ? error.name : "unknown");
    return jsonResponse(errorBody("unavailable", "The picker request failed unexpectedly."), 500, headers);
  }
}
