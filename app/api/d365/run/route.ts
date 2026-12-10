import { ConfigurationError } from "@/lib/ai/mcp-config";
import { readD365Settings } from "@/lib/d365/d365-config";
import { D365_RUN_BODY_LIMIT_BYTES, assertLoopbackRequest, parseRunRequest } from "@/lib/d365/d365-request";
import { EdgeDriver } from "@/lib/d365/edge-driver";
import { runScripts } from "@/lib/d365/runner";
import { HttpError, assertSameOrigin, jsonResponse, readJsonBody } from "@/lib/http/request-guards";
import { SSE_HEADERS, encodeSseData } from "@/lib/http/sse";
import type { D365ErrorCode, D365ErrorResponse, D365RunEvent } from "@/types/d365";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One browser profile, so only one run at a time.
const state = globalThis as typeof globalThis & { __d365Running?: boolean };

function errorResponse(code: D365ErrorCode, error: string, status: number): Response {
  const body: D365ErrorResponse = { ok: false, code, error };
  return jsonResponse(body, status);
}

export async function POST(request: Request): Promise<Response> {
  let settings;
  let scripts;
  try {
    assertSameOrigin(request);
    assertLoopbackRequest(request);
    settings = readD365Settings();
    scripts = parseRunRequest(await readJsonBody(request, D365_RUN_BODY_LIMIT_BYTES), settings.maxCasesPerRun);
  } catch (error) {
    if (error instanceof ConfigurationError) return errorResponse("not_configured", error.message, 503);
    if (error instanceof HttpError) return errorResponse("invalid_request", error.message, error.status);
    console.error("[api/d365/run] request validation failed", error instanceof Error ? error.name : "unknown");
    return errorResponse("invalid_request", "Invalid request.", 400);
  }

  if (state.__d365Running) {
    return errorResponse("busy", "A test run is already in progress. Wait for it to finish or cancel it.", 409);
  }
  state.__d365Running = true;

  const abortController = new AbortController();
  const abort = () => abortController.abort();
  if (request.signal.aborted) abort();
  request.signal.addEventListener("abort", abort, { once: true });

  const runSettings = settings;
  const runScriptsList = scripts;
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: D365RunEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encodeSseData(event));
        } catch {
          closed = true;
        }
      };
      runScripts({
        settings: runSettings,
        scripts: runScriptsList,
        driver: new EdgeDriver(runSettings.profileDir),
        emit,
        signal: abortController.signal,
      })
        .catch((error: unknown) => {
          console.error("[api/d365/run] run failed", error instanceof Error ? error.name : "unknown");
          emit({ type: "error", message: "The test run failed unexpectedly." });
        })
        .finally(() => {
          state.__d365Running = false;
          request.signal.removeEventListener("abort", abort);
          emit({ type: "done" });
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Already closed by the client.
            }
          }
        });
    },
    cancel() {
      closed = true;
      abort();
    },
  });

  return new Response(stream, { status: 200, headers: new Headers(SSE_HEADERS) });
}
