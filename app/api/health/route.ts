import { getCopilotAuthSummary } from "@/lib/ai/copilot-client";
import { readAdoMcpSettings, resolveAdoMcpEntry } from "@/lib/ai/mcp-config";
import { jsonResponse } from "@/lib/http/request-guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Reports whether the Copilot SDK started and is signed in. It does not
 * contact Azure DevOps, so it never claims Azure DevOps access.
 */
export async function GET(): Promise<Response> {
  let adoConfiguration: "valid" | "invalid";
  try {
    readAdoMcpSettings();
    resolveAdoMcpEntry();
    adoConfiguration = "valid";
  } catch {
    adoConfiguration = "invalid";
  }
  const azureDevOps = "checked on first chat request";

  try {
    const { authenticated } = await getCopilotAuthSummary();
    return jsonResponse({
      status: authenticated && adoConfiguration === "valid" ? "ok" : "degraded",
      sdk: "initialized",
      copilotAuthenticated: authenticated,
      adoConfiguration,
      azureDevOps,
    });
  } catch (error) {
    console.error("[api/health] Copilot SDK unavailable", error);
    return jsonResponse(
      {
        status: "unavailable",
        sdk: "failed",
        copilotAuthenticated: false,
        adoConfiguration,
        azureDevOps,
      },
      503,
    );
  }
}
