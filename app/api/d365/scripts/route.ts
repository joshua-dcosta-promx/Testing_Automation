import { ConfigurationError } from "@/lib/ai/mcp-config";
import { UserFacingError } from "@/lib/ai/copilot-session";
import { openCopilotGenerationSession } from "@/lib/d365/copilot-generation-session";
import { readD365Settings } from "@/lib/d365/d365-config";
import { D365_GENERATE_BODY_LIMIT_BYTES, parseGenerateRequest } from "@/lib/d365/d365-request";
import { GenerationAbortedError, generateScripts } from "@/lib/d365/script-generator";
import { HttpError, assertSameOrigin, jsonResponse, readJsonBody } from "@/lib/http/request-guards";
import type { D365ErrorCode, D365ErrorResponse } from "@/types/d365";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const state = globalThis as typeof globalThis & { __d365Generating?: boolean };

function errorResponse(code: D365ErrorCode, error: string, status: number): Response {
  const body: D365ErrorResponse = { ok: false, code, error };
  return jsonResponse(body, status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const settings = readD365Settings();
    const cases = parseGenerateRequest(await readJsonBody(request, D365_GENERATE_BODY_LIMIT_BYTES), settings.maxCasesPerRun);
    if (state.__d365Generating) {
      return errorResponse("busy", "Scripts are already being generated. Wait for that to finish.", 409);
    }
    state.__d365Generating = true;
    try {
      const result = await generateScripts(
        cases,
        () => openCopilotGenerationSession(request.signal),
        settings.generationTimeoutMs,
        request.signal,
      );
      return jsonResponse(result);
    } finally {
      state.__d365Generating = false;
    }
  } catch (error) {
    if (error instanceof ConfigurationError) return errorResponse("not_configured", error.message, 503);
    if (error instanceof HttpError) return errorResponse("invalid_request", error.message, error.status);
    if (error instanceof UserFacingError) return errorResponse("generation_failed", error.message, 503);
    if (error instanceof GenerationAbortedError) return errorResponse("unavailable", error.message, 400);
    console.error("[api/d365/scripts] unexpected failure", error instanceof Error ? error.name : "unknown");
    return errorResponse("generation_failed", "Scripts could not be generated. Please try again.", 500);
  }
}
