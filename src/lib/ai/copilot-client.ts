import { mkdir } from "node:fs/promises";
import { CopilotClient } from "@github/copilot-sdk";
import { resolveCopilotDataDir } from "./mcp-config";

interface CopilotClientState {
  client: CopilotClient | null;
  starting: Promise<CopilotClient> | null;
  shutdownHooked: boolean;
}

const globalState = globalThis as typeof globalThis & {
  __devopsCopilotClient?: CopilotClientState;
};

function state(): CopilotClientState {
  globalState.__devopsCopilotClient ??= { client: null, starting: null, shutdownHooked: false };
  return globalState.__devopsCopilotClient;
}

function hookShutdown(current: CopilotClientState): void {
  if (current.shutdownHooked) return;
  current.shutdownHooked = true;
  const shutdown = () => {
    void stopCopilotClient();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

/**
 * Returns the process-wide Copilot client, starting it on first use.
 * Concurrent callers share one start attempt; a failed start is not cached.
 */
export function getCopilotClient(): Promise<CopilotClient> {
  const current = state();
  if (current.client) return Promise.resolve(current.client);
  if (current.starting) return current.starting;

  current.starting = (async () => {
    const baseDirectory = resolveCopilotDataDir();
    await mkdir(baseDirectory, { recursive: true, mode: 0o700 });
    const client = new CopilotClient({
      mode: "empty",
      baseDirectory,
      workingDirectory: baseDirectory,
      logLevel: "error",
    });
    try {
      await client.start();
    } catch (error) {
      await client.forceStop().catch(() => undefined);
      throw error;
    }
    current.client = client;
    hookShutdown(current);
    return client;
  })();

  current.starting.then(
    () => {
      current.starting = null;
    },
    () => {
      current.starting = null;
    },
  );
  return current.starting;
}

export async function stopCopilotClient(): Promise<void> {
  const current = state();
  const client = current.client;
  current.client = null;
  if (!client) return;
  try {
    await client.stop();
  } catch {
    await client.forceStop().catch(() => undefined);
  }
}

export interface CopilotAuthSummary {
  authenticated: boolean;
}

export async function getCopilotAuthSummary(): Promise<CopilotAuthSummary> {
  const client = await getCopilotClient();
  const status = await client.getAuthStatus();
  return { authenticated: status.isAuthenticated === true };
}
