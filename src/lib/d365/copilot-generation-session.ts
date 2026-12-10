import { randomUUID } from "node:crypto";
import type { CopilotSession } from "@github/copilot-sdk";
import { getCopilotClient } from "../ai/copilot-client";
import { UserFacingError } from "../ai/copilot-session";
import { type GenerationSession, SCRIPT_GENERATION_INSTRUCTIONS } from "./script-generator";

/**
 * Opens a temporary Copilot session with no tools and no MCP servers. It can
 * only answer with text; every permission request is rejected. The session is
 * deleted when closed so prompts are not kept for later resumption.
 */
export async function openCopilotGenerationSession(signal: AbortSignal): Promise<GenerationSession> {
  const client = await getCopilotClient();
  const auth = await client.getAuthStatus();
  if (!auth.isAuthenticated) {
    throw new UserFacingError(
      "GitHub Copilot is not signed in for this server. Sign in with the Copilot CLI on the server and try again.",
    );
  }

  const sessionId = `d365-scripts-${randomUUID()}`;
  const session: CopilotSession = await client.createSession({
    sessionId,
    availableTools: [],
    systemMessage: { mode: "append", content: SCRIPT_GENERATION_INSTRUCTIONS },
    streaming: false,
    onPermissionRequest: async () => ({ kind: "reject", feedback: "Tools are not available for script generation." }),
  });

  const onAbort = () => void session.abort().catch(() => undefined);
  signal.addEventListener("abort", onAbort, { once: true });

  return {
    async ask(prompt, schema, timeoutMs) {
      const reply = await session.sendAndWait({ prompt, responseSchema: schema }, timeoutMs);
      return reply?.data.content;
    },
    async close() {
      signal.removeEventListener("abort", onAbort);
      await session.disconnect().catch(() => undefined);
      await client.deleteSession(sessionId).catch(() => undefined);
    },
  };
}
