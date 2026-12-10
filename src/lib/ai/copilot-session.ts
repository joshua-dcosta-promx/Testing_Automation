import type {
  CopilotSession,
  PermissionHandler,
  PermissionRequestResult,
  ResumeSessionConfig,
  SessionEvent,
} from "@github/copilot-sdk";
import type { ChatStreamEvent } from "../../types/chat-stream";
import { AGENT_INSTRUCTIONS } from "./agent-instructions";
import { getCopilotClient } from "./copilot-client";
import {
  FUNCTIONAL_RESPONSE_SCHEMA,
  FunctionalDraftError,
  isFunctionalDraftRequest,
  parseFunctionalDraft,
} from "./functional-draft";
import {
  ADO_MCP_SERVER_NAME,
  ConfigurationError,
  buildAdoMcpServerConfig,
  readAdoMcpSettings,
} from "./mcp-config";
import { PendingPermissionRegistry } from "./pending-permissions";
import { summarizePermissionArgs } from "./permission-details";
import { KeyedSerialQueue } from "./request-queue";
import { deriveSessionId } from "./session-id";

const MCP_READY_TIMEOUT_MS = 120_000;
const MCP_POLL_INTERVAL_MS = 1_000;
const GENERIC_FAILURE_MESSAGE = "The assistant could not complete the request. Please try again.";

/** An error whose message is safe to show to the browser. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

interface ActiveTurn {
  ownerId: string;
  conversationId: string;
  signal: AbortSignal;
  emit: (event: ChatStreamEvent) => void;
  /** Functional turns buffer the structured reply instead of streaming raw JSON. */
  functional: boolean;
  lastRootMessage: string | null;
  streamedMessageIds: Set<string>;
  adoToolCallIds: Set<string>;
  adoToolSucceeded: boolean;
  finish: (error?: Error) => void;
}

interface SessionEntry {
  sessionId: string;
  session: CopilotSession;
  activeTurn: ActiveTurn | null;
  mcpReady: boolean;
  unsubscribe: () => void;
}

interface SessionState {
  sessions: Map<string, SessionEntry>;
  queue: KeyedSerialQueue;
  permissions: PendingPermissionRegistry;
}

const globalState = globalThis as typeof globalThis & {
  __devopsCopilotSessions?: SessionState;
};

function state(): SessionState {
  globalState.__devopsCopilotSessions ??= {
    sessions: new Map(),
    queue: new KeyedSerialQueue(),
    permissions: new PendingPermissionRegistry(),
  };
  return globalState.__devopsCopilotSessions;
}

export function getPermissionRegistry(): PendingPermissionRegistry {
  return state().permissions;
}

/** Converts any thrown value into a message that is safe for the browser. */
export function toUserFacingMessage(error: unknown): string {
  if (error instanceof UserFacingError || error instanceof ConfigurationError) {
    return error.message;
  }
  console.error("[copilot-session]", error);
  return GENERIC_FAILURE_MESSAGE;
}

function safeEmit(turn: ActiveTurn, event: ChatStreamEvent): void {
  try {
    turn.emit(event);
  } catch {
    // The client stream has already closed; nothing else to do.
  }
}

function createPermissionHandler(entryRef: { current: SessionEntry | null }): PermissionHandler {
  return async (request): Promise<PermissionRequestResult> => {
    if (request.kind !== "mcp" || request.serverName !== ADO_MCP_SERVER_NAME) {
      return { kind: "reject", feedback: "Only Azure DevOps tools are available in this assistant." };
    }
    if (request.readOnly === true) {
      return { kind: "approve-once" };
    }

    const entry = entryRef.current;
    const turn = entry?.activeTurn;
    if (!entry || !turn || turn.signal.aborted) {
      return { kind: "reject", feedback: "No user is available to approve this change." };
    }

    const { requestId, decision } = state().permissions.register(
      { ownerId: turn.ownerId, conversationId: turn.conversationId, sessionId: entry.sessionId },
      turn.signal,
    );
    const toolTitle = request.toolTitle?.trim() || request.toolName;
    const details = summarizePermissionArgs(request.args);
    safeEmit(turn, {
      type: "confirmation",
      requestId,
      toolTitle,
      description: `The assistant wants to run "${toolTitle}", which can change data in Azure DevOps.`,
      ...(details.length > 0 ? { details } : {}),
    });

    const approved = await decision;
    if (approved) {
      return { kind: "approve-once", approvedInteractively: true };
    }
    return { kind: "reject", feedback: "The user did not approve this change." };
  };
}

function handleSessionEvent(entry: SessionEntry, event: SessionEvent): void {
  const turn = entry.activeTurn;
  if (!turn) return;

  switch (event.type) {
    case "assistant.message_delta": {
      if (event.data.parentToolCallId || !event.data.deltaContent || turn.functional) return;
      turn.streamedMessageIds.add(event.data.messageId);
      safeEmit(turn, { type: "text", text: event.data.deltaContent });
      return;
    }
    case "assistant.message": {
      if (event.data.parentToolCallId) return;
      if (turn.functional) {
        if (event.data.content) turn.lastRootMessage = event.data.content;
        return;
      }
      if (!turn.streamedMessageIds.has(event.data.messageId) && event.data.content) {
        safeEmit(turn, { type: "text", text: event.data.content });
      }
      return;
    }
    case "tool.execution_start": {
      if (event.data.mcpServerName !== ADO_MCP_SERVER_NAME) return;
      turn.adoToolCallIds.add(event.data.toolCallId);
      const toolName = event.data.mcpToolName ?? event.data.toolName;
      safeEmit(turn, { type: "status", status: `Querying Azure DevOps (${toolName})…` });
      return;
    }
    case "tool.execution_complete": {
      if (turn.adoToolCallIds.has(event.data.toolCallId) && event.data.success) {
        turn.adoToolSucceeded = true;
      }
      return;
    }
    case "session.idle": {
      turn.finish();
      return;
    }
    case "session.error": {
      console.error("[copilot-session] session.error", event.data.errorType, event.data.message);
      turn.finish(new UserFacingError(GENERIC_FAILURE_MESSAGE));
      return;
    }
    default:
      return;
  }
}

async function openSession(sessionId: string): Promise<SessionEntry> {
  const settings = readAdoMcpSettings();
  const client = await getCopilotClient();
  const auth = await client.getAuthStatus();
  if (!auth.isAuthenticated) {
    throw new UserFacingError(
      "GitHub Copilot is not signed in for this server. Sign in with the Copilot CLI on the server and try again.",
    );
  }

  const entryRef: { current: SessionEntry | null } = { current: null };
  const config: ResumeSessionConfig = {
    mcpServers: { [ADO_MCP_SERVER_NAME]: buildAdoMcpServerConfig(settings) },
    availableTools: [`mcp:${ADO_MCP_SERVER_NAME}`],
    systemMessage: { mode: "append", content: AGENT_INSTRUCTIONS },
    streaming: true,
    onPermissionRequest: createPermissionHandler(entryRef),
  };

  let session: CopilotSession;
  try {
    session = await client.resumeSession(sessionId, config);
  } catch {
    session = await client.createSession({ ...config, sessionId });
  }

  const entry: SessionEntry = {
    sessionId,
    session,
    activeTurn: null,
    mcpReady: false,
    unsubscribe: () => undefined,
  };
  entry.unsubscribe = session.on((event) => handleSessionEvent(entry, event));
  entryRef.current = entry;
  return entry;
}

async function getSessionEntry(sessionId: string): Promise<SessionEntry> {
  const sessions = state().sessions;
  const existing = sessions.get(sessionId);
  if (existing) return existing;
  const entry = await openSession(sessionId);
  sessions.set(sessionId, entry);
  return entry;
}

async function discardSession(entry: SessionEntry): Promise<void> {
  const sessions = state().sessions;
  if (sessions.get(entry.sessionId) === entry) {
    sessions.delete(entry.sessionId);
  }
  state().permissions.denyAllForSession(entry.sessionId);
  entry.unsubscribe();
  await entry.session.disconnect().catch(() => undefined);
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

async function ensureAzureDevOpsReady(entry: SessionEntry, signal: AbortSignal): Promise<void> {
  if (entry.mcpReady) return;
  const deadline = Date.now() + MCP_READY_TIMEOUT_MS;

  for (;;) {
    if (signal.aborted) return;
    const { servers } = await entry.session.rpc.mcp.list();
    const server = servers.find((candidate) => candidate.name === ADO_MCP_SERVER_NAME);
    const status = server?.status;

    if (status === "connected") break;
    if (status === "needs-auth") {
      throw new UserFacingError(
        "Azure DevOps needs you to sign in. Complete the sign-in on the server and try again.",
      );
    }
    if (status === "failed" || status === "disabled" || status === "stopped" || status === "not_configured") {
      if (server?.error) {
        console.error("[copilot-session] Azure DevOps MCP error:", server.error);
      }
      throw new UserFacingError("Azure DevOps is unavailable right now. Check the server configuration and try again.");
    }
    if (Date.now() >= deadline) {
      throw new UserFacingError("Timed out while connecting to Azure DevOps. Please try again.");
    }
    await delay(MCP_POLL_INTERVAL_MS, signal);
  }

  const { tools } = await entry.session.rpc.mcp.listTools({ serverName: ADO_MCP_SERVER_NAME });
  if (!tools || tools.length === 0) {
    throw new UserFacingError("Azure DevOps connected but exposed no tools. Check the server configuration.");
  }
  entry.mcpReady = true;
}

export interface ChatTurnInput {
  ownerId: string;
  conversationId: string;
  message: string;
  signal: AbortSignal;
  emit: (event: ChatStreamEvent) => void;
}

async function runTurn(input: ChatTurnInput, sessionId: string): Promise<void> {
  if (input.signal.aborted) return;
  input.emit({ type: "status", status: "Connecting to Azure DevOps…" });

  const entry = await getSessionEntry(sessionId);
  try {
    await ensureAzureDevOpsReady(entry, input.signal);
  } catch (error) {
    await discardSession(entry);
    throw error;
  }
  if (input.signal.aborted) return;

  let resolveDone!: () => void;
  let rejectDone!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  let finished = false;
  const turn: ActiveTurn = {
    ownerId: input.ownerId,
    conversationId: input.conversationId,
    signal: input.signal,
    emit: input.emit,
    functional: isFunctionalDraftRequest(input.message),
    lastRootMessage: null,
    streamedMessageIds: new Set(),
    adoToolCallIds: new Set(),
    adoToolSucceeded: false,
    finish: (error) => {
      if (finished) return;
      finished = true;
      if (error) rejectDone(error);
      else resolveDone();
    },
  };

  const onAbort = () => {
    state().permissions.denyAllForSession(sessionId);
    void entry.session.abort().catch(() => undefined);
    turn.finish();
  };

  entry.activeTurn = turn;
  input.signal.addEventListener("abort", onAbort, { once: true });
  try {
    input.emit({ type: "status", status: turn.functional ? "Drafting test cases…" : "Thinking…" });
    await entry.session.send({
      prompt: input.message,
      ...(turn.functional ? { responseSchema: FUNCTIONAL_RESPONSE_SCHEMA } : {}),
    });
    await done;
  } catch (error) {
    if (!(error instanceof UserFacingError)) {
      await discardSession(entry);
    }
    throw error;
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    state().permissions.denyAllForSession(sessionId);
    if (entry.activeTurn === turn) {
      entry.activeTurn = null;
    }
  }

  if (input.signal.aborted) return;
  if (turn.functional) {
    emitFunctionalDraft(turn);
  }
  input.emit({ type: "source", source: turn.adoToolSucceeded ? "azure-devops" : "assistant" });
}

function emitFunctionalDraft(turn: ActiveTurn): void {
  if (!turn.lastRootMessage) {
    throw new UserFacingError("The assistant did not return a test case draft. No test cases were created. Please try again.");
  }
  try {
    const draft = parseFunctionalDraft(turn.lastRootMessage);
    turn.emit({ type: "functional", ...draft });
  } catch (error) {
    if (error instanceof FunctionalDraftError) {
      console.error("[copilot-session] invalid functional draft:", error.message);
      throw new UserFacingError(
        `The assistant returned an invalid test case draft (${error.message}) No test cases were created. Please try again.`,
      );
    }
    throw error;
  }
}

/**
 * Runs one chat turn on the owner's conversation session. Turns for the same
 * conversation run one at a time, in arrival order.
 */
export function runChatTurn(input: ChatTurnInput): Promise<void> {
  const sessionId = deriveSessionId(input.ownerId, input.conversationId);
  return state().queue.run(sessionId, () => runTurn(input, sessionId));
}
