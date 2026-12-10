"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Bot,
  ClipboardCheck,
  FileText,
  FlaskConical,
  History,
  LayoutList,
  ListChecks,
  Menu,
  MessageSquarePlus,
  Mic,
  PanelLeftClose,
  Paperclip,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  User,
  Video,
  BarChart3,
  type LucideIcon,
} from "lucide-react";
import type { ChatMessage, Conversation, Flow, FunctionalPayload } from "../types/chat";
import type { ChatStreamEvent } from "../types/chat-stream";
import type { PickerSelection } from "../types/picker";
import { FLOWS } from "../lib/flows";
import { conversationEngine, createId } from "../lib/conversation-engine";
import { applyStreamEvent, finalizeMessage, updateConfirmation, updatePayload } from "../lib/chat-reducer";
import { MESSAGE_MAX_LENGTH, buildCreateSelectedCasesPrompt } from "../lib/test-case-prompt";
import { MessageContent, sourceLabel, type FunctionalActions } from "./message-content";
import { TestCasePicker } from "./test-case-picker";
import { D365RunPanel } from "./d365-run-panel";

const FLOW_ICONS: Record<Flow["id"], LucideIcon> = {
  sanity: ClipboardCheck,
  functional: FlaskConical,
  regression: RefreshCw,
  manual: FileText,
  storyboard: Video,
  report: BarChart3,
};

const MOBILE_QUERY = "(max-width: 760px)";
const TITLE_LENGTH = 60;

interface ActiveTurn {
  generation: number;
  conversationId: string;
  messageId: string;
  controller: AbortController;
}

function newConversation(): Conversation {
  return { id: createId(), title: "New conversation", updatedAt: Date.now(), messages: [] };
}

function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function AssistantShell() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [busyConversationId, setBusyConversationId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Held for the later reviewed-execution phase; nothing runs from it yet.
  const [pickerSelection, setPickerSelection] = useState<PickerSelection | null>(null);
  const [d365Open, setD365Open] = useState(false);

  const generationRef = useRef(0);
  const turnRef = useRef<ActiveTurn | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeConversation = conversations.find((conversation) => conversation.id === activeId) ?? null;
  const busy = busyConversationId !== null;

  useEffect(() => {
    const media = window.matchMedia(MOBILE_QUERY);
    const sync = () => {
      setIsMobile(media.matches);
      setSidebarOpen(!media.matches);
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => () => turnRef.current?.controller.abort(), []);

  const updateMessage = useCallback(
    (conversationId: string, messageId: string, update: (message: ChatMessage) => ChatMessage) => {
      setConversations((previous) =>
        previous.map((conversation) =>
          conversation.id === conversationId
            ? {
                ...conversation,
                messages: conversation.messages.map((message) =>
                  message.id === messageId ? update(message) : message,
                ),
              }
            : conversation,
        ),
      );
    },
    [],
  );

  /** Stops the in-flight turn, if any, and ignores anything it still delivers. */
  const stopActiveTurn = useCallback(() => {
    const turn = turnRef.current;
    if (!turn) return;
    turnRef.current = null;
    generationRef.current += 1;
    turn.controller.abort();
    updateMessage(turn.conversationId, turn.messageId, (message) => finalizeMessage(message, { interrupted: true }));
    setBusyConversationId(null);
  }, [updateMessage]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const list = listRef.current;
    if (list) list.scrollTo({ top: list.scrollHeight, behavior });
  }, []);

  useLayoutEffect(() => {
    if (atBottom) scrollToBottom("auto");
  }, [activeConversation?.messages, atBottom, scrollToBottom]);

  useLayoutEffect(() => {
    setAtBottom(true);
    scrollToBottom("auto");
  }, [activeId, scrollToBottom]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
  }, [input]);

  const send = useCallback(
    (rawText: string): boolean => {
      const text = rawText.trim();
      if (!text) return false;
      if (text.length > MESSAGE_MAX_LENGTH) {
        setInputError(`Messages can be at most ${MESSAGE_MAX_LENGTH} characters.`);
        return false;
      }
      if (turnRef.current) {
        setInputError("Wait for the current response to finish, or cancel it.");
        return false;
      }
      setInputError(null);

      let conversation = activeConversation;
      if (!conversation) {
        conversation = newConversation();
        const created = conversation;
        setConversations((previous) => [created, ...previous]);
        setActiveId(created.id);
      }
      const conversationId = conversation.id;
      const now = Date.now();
      const userMessage: ChatMessage = { id: createId(), role: "user", text, timestamp: now, payloads: [] };
      const assistantMessage: ChatMessage = {
        id: createId(),
        role: "assistant",
        text: "",
        timestamp: now,
        payloads: [],
        pending: true,
        status: "Connecting…",
      };
      setConversations((previous) =>
        previous.map((item) =>
          item.id === conversationId
            ? {
                ...item,
                title: item.messages.length === 0 ? titleFrom(text) : item.title,
                updatedAt: now,
                messages: [...item.messages, userMessage, assistantMessage],
              }
            : item,
        ),
      );

      const generation = ++generationRef.current;
      const controller = new AbortController();
      turnRef.current = { generation, conversationId, messageId: assistantMessage.id, controller };
      setBusyConversationId(conversationId);
      setAtBottom(true);

      const isCurrent = () => generationRef.current === generation && turnRef.current?.generation === generation;
      const onEvent = (event: ChatStreamEvent) => {
        if (!isCurrent()) return;
        updateMessage(conversationId, assistantMessage.id, (message) => applyStreamEvent(message, event));
      };

      const run = async () => {
        try {
          await conversationEngine.stream({ conversationId, message: text, signal: controller.signal, onEvent });
        } catch (error) {
          if (isCurrent() && !controller.signal.aborted) {
            const message = error instanceof Error && error.message ? error.message : "The request failed.";
            updateMessage(conversationId, assistantMessage.id, (current) => ({
              ...current,
              payloads: [...current.payloads, { kind: "notice", tone: "error", message }],
            }));
          }
        } finally {
          if (isCurrent()) {
            turnRef.current = null;
            updateMessage(conversationId, assistantMessage.id, (message) => finalizeMessage(message));
            setConversations((previous) =>
              previous.map((item) => (item.id === conversationId ? { ...item, updatedAt: Date.now() } : item)),
            );
            setBusyConversationId(null);
          }
        }
      };
      void run();
      return true;
    },
    [activeConversation, updateMessage],
  );

  const submitComposer = () => {
    if (busy) return;
    const text = input;
    if (!text.trim()) return;
    if (send(text)) setInput("");
  };

  const closeDrawerOnMobile = () => {
    if (isMobile) setSidebarOpen(false);
  };

  const startNewConversation = () => {
    stopActiveTurn();
    setActiveId(null);
    setInput("");
    setInputError(null);
    closeDrawerOnMobile();
  };

  /** Replaces the active conversation with a fresh one; the new ID also starts a fresh server session. */
  const restartConversation = () => {
    if (!activeConversation) return;
    stopActiveTurn();
    const fresh = newConversation();
    const previousId = activeConversation.id;
    setConversations((previous) => previous.map((item) => (item.id === previousId ? fresh : item)));
    setActiveId(fresh.id);
    setInputError(null);
  };

  const switchConversation = (conversationId: string) => {
    if (conversationId !== activeId) {
      stopActiveTurn();
      setActiveId(conversationId);
      setInputError(null);
    }
    closeDrawerOnMobile();
  };

  const runFlow = (flow: Flow) => {
    closeDrawerOnMobile();
    if (busy) {
      setInputError("Wait for the current response to finish, or cancel it.");
      return;
    }
    send(flow.example);
  };

  const decide = async (conversationId: string, messageId: string, requestId: string, approved: boolean) => {
    updateMessage(conversationId, messageId, (message) => updateConfirmation(message, requestId, { state: "submitting" }));
    try {
      await conversationEngine.approve(conversationId, requestId, approved);
      updateMessage(conversationId, messageId, (message) =>
        updateConfirmation(message, requestId, { state: approved ? "approved" : "denied" }),
      );
    } catch (error) {
      const status = (error as { status?: number }).status;
      const message = error instanceof Error ? error.message : "The decision could not be sent.";
      updateMessage(conversationId, messageId, (current) =>
        updateConfirmation(current, requestId, status === 409 ? { state: "expired" } : { state: "failed", error: message }),
      );
    }
  };

  const functionalActionsFor =
    (conversationId: string, messageId: string) =>
    (payloadIndex: number): FunctionalActions => {
      const update = (change: (payload: FunctionalPayload) => FunctionalPayload) =>
        updateMessage(conversationId, messageId, (message) =>
          updatePayload(message, payloadIndex, (payload) => (payload.kind === "functional" ? change(payload) : payload)),
        );
      const findPayload = (): FunctionalPayload | undefined => {
        const conversation = conversations.find((item) => item.id === conversationId);
        const payload = conversation?.messages.find((item) => item.id === messageId)?.payloads[payloadIndex];
        return payload?.kind === "functional" ? payload : undefined;
      };

      return {
        onToggleCase: (caseId) =>
          update((payload) => ({
            ...payload,
            error: undefined,
            selectedIds: payload.selectedIds.includes(caseId)
              ? payload.selectedIds.filter((id) => id !== caseId)
              : payload.cases.filter((item) => item.id === caseId || payload.selectedIds.includes(item.id)).map((item) => item.id),
          })),
        onToggleAll: (select) =>
          update((payload) => ({ ...payload, error: undefined, selectedIds: select ? payload.cases.map((item) => item.id) : [] })),
        onEditFirstTitle: (title) =>
          update((payload) => ({
            ...payload,
            cases: payload.cases.map((item, index) =>
              index === 0 && item.title !== title ? { ...item, title, status: "edited" } : item,
            ),
          })),
        onReject: () =>
          update((payload) => ({
            ...payload,
            decision: "rejected",
            cases: payload.cases.map((item) => ({ ...item, status: "rejected" })),
          })),
        onCreateSelected: () => {
          const payload = findPayload();
          if (!payload || payload.decision !== "open") return;
          if (conversationId !== activeId) return;
          const selected = payload.cases.filter((item) => payload.selectedIds.includes(item.id));
          if (selected.length === 0) return;
          const prompt = buildCreateSelectedCasesPrompt(selected);
          if (prompt.length > MESSAGE_MAX_LENGTH) {
            update((current) => ({
              ...current,
              error: `The selected cases are too long to send together (limit ${MESSAGE_MAX_LENGTH} characters). Select fewer cases.`,
            }));
            return;
          }
          if (!send(prompt)) return;
          update((current) => ({
            ...current,
            error: undefined,
            decision: "submitted",
            cases: current.cases.map((item) =>
              current.selectedIds.includes(item.id) && item.status === "pending" ? { ...item, status: "approved" } : item,
            ),
          }));
        },
      };
    };

  const onListScroll = () => {
    const list = listRef.current;
    if (!list) return;
    setAtBottom(list.scrollHeight - list.scrollTop - list.clientHeight < 48);
  };

  const recent = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  const messages = activeConversation?.messages ?? [];
  const activeBusy = busyConversationId !== null && busyConversationId === activeConversation?.id;

  return (
    <div className="shell" data-sidebar={sidebarOpen ? "open" : "closed"} data-mobile={isMobile ? "true" : "false"}>
      {isMobile && sidebarOpen ? (
        <button type="button" className="drawer-backdrop" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />
      ) : null}

      <aside
        id="assistant-sidebar"
        className="sidebar"
        aria-label="Conversations and testing flows"
        aria-hidden={!sidebarOpen}
        inert={!sidebarOpen ? true : undefined}
      >
        <div className="sidebar-top">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <Bot size={18} />
            </span>
            <span className="brand-name">DevOps Testing Assistant</span>
          </div>
          <button type="button" className="icon-btn" aria-label="Hide sidebar" onClick={() => setSidebarOpen(false)}>
            <PanelLeftClose size={18} aria-hidden="true" />
          </button>
        </div>

        <button type="button" className="btn btn-primary btn-block" onClick={startNewConversation}>
          <MessageSquarePlus size={16} aria-hidden="true" /> New conversation
        </button>

        <section className="sidebar-section" aria-labelledby="picker-heading">
          <h2 id="picker-heading" className="sidebar-heading">
            <ListChecks size={14} aria-hidden="true" /> Azure DevOps test cases
          </h2>
          <button type="button" className="nav-item" onClick={() => setPickerOpen(true)}>
            <ListChecks size={16} aria-hidden="true" />
            <span>Pick test cases</span>
          </button>
          {pickerSelection ? (
            <p className="picker-selection" role="status">
              {pickerSelection.cases.length} case{pickerSelection.cases.length === 1 ? "" : "s"} selected from{" "}
              {pickerSelection.suiteName} ({pickerSelection.project})
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setPickerSelection(null)}>
                Clear
              </button>
            </p>
          ) : null}
          {pickerSelection ? (
            <button type="button" className="nav-item" onClick={() => setD365Open(true)}>
              <PlayCircle size={16} aria-hidden="true" />
              <span>Script and run in Dynamics 365</span>
            </button>
          ) : null}
        </section>

        <nav className="sidebar-section" aria-labelledby="flows-heading">
          <h2 id="flows-heading" className="sidebar-heading">
            <LayoutList size={14} aria-hidden="true" /> Testing flows
          </h2>
          <ul className="nav-list">
            {FLOWS.map((flow) => {
              const Icon = FLOW_ICONS[flow.id];
              return (
                <li key={flow.id}>
                  <button type="button" className="nav-item" title={flow.description} onClick={() => runFlow(flow)}>
                    <Icon size={16} aria-hidden="true" />
                    <span>{flow.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <section className="sidebar-section sidebar-recent" aria-labelledby="recent-heading">
          <h2 id="recent-heading" className="sidebar-heading">
            <History size={14} aria-hidden="true" /> Recent
          </h2>
          {recent.length === 0 ? (
            <p className="sidebar-empty">No conversations yet. They are kept only until you reload.</p>
          ) : (
            <ul className="nav-list">
              {recent.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    className={`nav-item conversation-item${conversation.id === activeId ? " is-active" : ""}`}
                    aria-current={conversation.id === activeId ? "true" : undefined}
                    onClick={() => switchConversation(conversation.id)}
                  >
                    <span className="conversation-title">{conversation.title}</span>
                    <span className="conversation-time">
                      {busyConversationId === conversation.id ? "Responding…" : formatTime(conversation.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>

      <main className="main" aria-label="Chat">
        <header className="topbar">
          {!sidebarOpen ? (
            <button
              type="button"
              className="icon-btn"
              aria-label="Show sidebar"
              aria-controls="assistant-sidebar"
              aria-expanded={false}
              onClick={() => setSidebarOpen(true)}
            >
              <Menu size={18} aria-hidden="true" />
            </button>
          ) : null}
          <h1 className="topbar-title">{activeConversation?.title ?? "DevOps Testing Assistant"}</h1>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={restartConversation}
            disabled={!activeConversation || activeConversation.messages.length === 0}
          >
            <RotateCcw size={15} aria-hidden="true" /> <span className="hide-narrow">Restart</span>
          </button>
        </header>

        <div className="messages" ref={listRef} onScroll={onListScroll}>
          {messages.length === 0 ? (
            <div className="welcome">
              <span className="welcome-mark" aria-hidden="true">
                <Bot size={28} />
              </span>
              <h2 className="welcome-title">How can I help with testing today?</h2>
              <p className="welcome-text">
                I work with your Azure DevOps project through the Azure DevOps MCP server. I&apos;ll ask which project to
                use, and any change in Azure DevOps needs your explicit approval.
              </p>
              <ul className="welcome-grid">
                {FLOWS.map((flow) => {
                  const Icon = FLOW_ICONS[flow.id];
                  return (
                    <li key={flow.id}>
                      <button type="button" className="flow-card" onClick={() => runFlow(flow)} disabled={busy}>
                        <span className="flow-icon" aria-hidden="true">
                          <Icon size={18} />
                        </span>
                        <span className="flow-label">{flow.label}</span>
                        <span className="flow-description">{flow.description}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <ol className="message-list" aria-live="polite" aria-relevant="additions">
              {messages.map((message) => (
                <li key={message.id} className={`message message-${message.role}`}>
                  <span className="avatar" aria-hidden="true">
                    {message.role === "user" ? <User size={16} /> : <Bot size={16} />}
                  </span>
                  <div className="message-main">
                    <div className="message-meta">
                      <span className="message-author">{message.role === "user" ? "You" : "Assistant"}</span>
                      <time dateTime={new Date(message.timestamp).toISOString()}>{formatTime(message.timestamp)}</time>
                      {message.role === "assistant" && message.source ? (
                        <span className={`source-badge source-${message.source}`}>{sourceLabel(message.source)}</span>
                      ) : null}
                    </div>
                    {message.role === "user" ? (
                      <div className="message-body">
                        <div className="message-text">{message.text}</div>
                      </div>
                    ) : (
                      <MessageContent
                        message={message}
                        busy={busy}
                        onDecide={(requestId, approved) =>
                          void decide(activeConversation!.id, message.id, requestId, approved)
                        }
                        functionalActions={functionalActionsFor(activeConversation!.id, message.id)}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

        {!atBottom && messages.length > 0 ? (
          <button
            type="button"
            className="scroll-bottom"
            aria-label="Scroll to latest message"
            onClick={() => {
              setAtBottom(true);
              scrollToBottom();
            }}
          >
            <ArrowDown size={16} aria-hidden="true" />
          </button>
        ) : null}

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            submitComposer();
          }}
        >
          {inputError ? (
            <p className="composer-error" role="alert">
              {inputError}
            </p>
          ) : null}
          <div className="composer-box">
            <button type="button" className="icon-btn" disabled aria-label="Attach file (not available)" title="Attachments are not available">
              <Paperclip size={18} aria-hidden="true" />
            </button>
            <label htmlFor="composer-input" className="sr-only">
              Message
            </label>
            <textarea
              id="composer-input"
              ref={textareaRef}
              className="composer-input"
              rows={1}
              value={input}
              maxLength={MESSAGE_MAX_LENGTH}
              placeholder="Ask about test plans, suites, cases or results…"
              onChange={(event) => {
                setInput(event.target.value);
                if (inputError) setInputError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submitComposer();
                }
              }}
            />
            <button type="button" className="icon-btn" disabled aria-label="Voice input (not available)" title="Voice input is not available">
              <Mic size={18} aria-hidden="true" />
            </button>
            {activeBusy ? (
              <button type="button" className="send-btn stop" aria-label="Cancel response" onClick={stopActiveTurn}>
                <Square size={16} aria-hidden="true" />
              </button>
            ) : (
              <button type="submit" className="send-btn" aria-label="Send message" disabled={busy || !input.trim()}>
                <Send size={16} aria-hidden="true" />
              </button>
            )}
          </div>
          <p className="composer-hint">
            <span>Enter to send · Shift+Enter for a new line</span>
            {input.length > MESSAGE_MAX_LENGTH * 0.9 ? (
              <span>
                {input.length}/{MESSAGE_MAX_LENGTH}
              </span>
            ) : null}
          </p>
        </form>
      </main>

      <TestCasePicker open={pickerOpen} onClose={() => setPickerOpen(false)} onConfirm={setPickerSelection} />
      {pickerSelection ? (
        <D365RunPanel open={d365Open} selection={pickerSelection} onClose={() => setD365Open(false)} />
      ) : null}
    </div>
  );
}
