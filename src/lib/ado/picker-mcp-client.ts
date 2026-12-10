import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { ADO_PICKER_MCP_DOMAINS, buildAdoMcpArgs, resolveAdoMcpEntry } from "../ai/mcp-config";
import { assertAllowedCall, verifyReadOnlyTools, type AllowedCall, type ToolMetadata } from "./picker-allowlist";
import type { PickerSettings } from "./picker-config";
import { PickerError, clipUpstreamMessage } from "./picker-errors";
import type { PickerCaller } from "./picker-service";

const RESULT_TEXT_MAX_LENGTH = 5_000_000;
const MAX_TOOL_LIST_PAGES = 20;
const CLIENT_INFO = { name: "devops-testing-assistant-picker", version: "0.1.0" };

export interface PickerServerParameters {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * Launches the pinned Azure DevOps MCP server from node_modules with only the
 * domains the picker needs. Authentication is always interactive.
 */
export function buildPickerServerParameters(
  settings: PickerSettings,
  entry: string = resolveAdoMcpEntry(),
): PickerServerParameters {
  return {
    command: process.execPath,
    args: buildAdoMcpArgs(entry, settings.organization, ADO_PICKER_MCP_DOMAINS, "interactive"),
    cwd: process.cwd(),
  };
}

interface CallToolResultLike {
  isError?: boolean;
  content?: unknown;
}

function firstText(result: CallToolResultLike): string | null {
  if (!Array.isArray(result.content)) return null;
  const first = result.content[0] as { type?: unknown; text?: unknown } | undefined;
  return first && first.type === "text" && typeof first.text === "string" ? first.text : null;
}

/** Turns a tool result into parsed JSON, or an explicit error. */
export function readJsonResult(result: CallToolResultLike): unknown {
  const text = firstText(result);
  if (result.isError) {
    throw new PickerError(
      "upstream_error",
      `Azure DevOps returned an error: ${text ? clipUpstreamMessage(text) : "no details were provided."}`,
    );
  }
  if (text === null || text.length > RESULT_TEXT_MAX_LENGTH) {
    throw new PickerError("unexpected_response", "Azure DevOps returned an unexpected response.");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new PickerError("unexpected_response", "Azure DevOps returned a response that is not JSON.");
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * One long-lived MCP connection to the picker's own server process. The
 * process starts on first use, restarts after it exits, and is stopped after
 * a timeout so no sign-in is left waiting in the background. Only allowlisted
 * read operations can be sent.
 */
export class PickerMcpClient implements PickerCaller {
  private connection: Promise<Client> | null = null;

  constructor(
    private readonly server: PickerServerParameters,
    private readonly timeoutMs: number,
  ) {}

  async call(call: AllowedCall, signal?: AbortSignal): Promise<unknown> {
    assertAllowedCall(call.name, call.arguments);
    const client = await this.connect();
    let result: CallToolResultLike;
    try {
      result = (await client.callTool({ name: call.name, arguments: call.arguments }, undefined, {
        timeout: this.timeoutMs,
        signal,
      })) as CallToolResultLike;
    } catch (error) {
      throw await this.translate(error);
    }
    return readJsonResult(result);
  }

  async close(): Promise<void> {
    const pending = this.connection;
    this.connection = null;
    if (!pending) return;
    const client = await pending.catch(() => null);
    await client?.close().catch(() => undefined);
  }

  private connect(): Promise<Client> {
    if (!this.connection) {
      const attempt: Promise<Client> = this.open(() => {
        if (this.connection === attempt) this.connection = null;
      });
      this.connection = attempt;
      attempt.catch(() => {
        if (this.connection === attempt) this.connection = null;
      });
    }
    return this.connection;
  }

  private async open(onClosed: () => void): Promise<Client> {
    const transport = new StdioClientTransport({
      command: this.server.command,
      args: this.server.args,
      env: this.server.env,
      cwd: this.server.cwd,
      // Server logs are discarded so nothing from the sign-in flow is echoed.
      stderr: "ignore",
    });
    // No client capabilities: the server cannot ask this client for input (elicitation).
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    client.onclose = onClosed;
    try {
      await client.connect(transport, { timeout: this.timeoutMs });
      verifyReadOnlyTools(await this.listAllTools(client));
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw this.toPickerError(error);
    }
  }

  private async listAllTools(client: Client): Promise<ToolMetadata[]> {
    const tools: ToolMetadata[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const result = await client.listTools(cursor ? { cursor } : undefined, { timeout: this.timeoutMs });
      tools.push(...result.tools);
      if (!result.nextCursor) return tools;
      cursor = result.nextCursor;
    }
    throw new PickerError("unsafe_server", "The Azure DevOps MCP server returned too many tool pages.");
  }

  private async translate(error: unknown): Promise<PickerError> {
    const translated = this.toPickerError(error);
    if (translated.code === "timeout") {
      // Stop the server so an unfinished sign-in does not keep waiting.
      await this.close();
    }
    return translated;
  }

  private toPickerError(error: unknown): PickerError {
    if (error instanceof PickerError) return error;
    if (isAbort(error)) return new PickerError("unavailable", "The request was cancelled.");
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
      return new PickerError(
        "timeout",
        `Azure DevOps did not respond within ${Math.round(this.timeoutMs / 1000)} seconds. ` +
          "If a Microsoft sign-in window opened, complete it and try again.",
      );
    }
    if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed) {
      return new PickerError(
        "unavailable",
        "The Azure DevOps MCP server stopped. It will be restarted on the next request.",
      );
    }
    const detail = error instanceof Error ? clipUpstreamMessage(error.message) : "";
    return new PickerError(
      "unavailable",
      `Could not use the Azure DevOps MCP server${detail ? `: ${detail}` : "."}`,
    );
  }
}

interface PickerClientHolder {
  key: string;
  client: PickerMcpClient;
}

const globalHolder = globalThis as typeof globalThis & { __adoPickerClient?: PickerClientHolder };

/** Returns the process-wide picker client, replacing it if the settings changed. */
export function getPickerClient(settings: PickerSettings): PickerMcpClient {
  const key = JSON.stringify(settings);
  const existing = globalHolder.__adoPickerClient;
  if (existing && existing.key === key) return existing.client;
  if (existing) void existing.client.close();
  const client = new PickerMcpClient(buildPickerServerParameters(settings), settings.timeoutMs);
  globalHolder.__adoPickerClient = { key, client };
  if (!existing) {
    process.once("exit", () => void globalHolder.__adoPickerClient?.client.close());
  }
  return client;
}
