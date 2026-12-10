"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckSquare,
  ClipboardList,
  Info,
  Pencil,
  Send,
  ShieldAlert,
  Square,
  X,
} from "lucide-react";
import type { ChatSource } from "../types/chat-stream";
import type { AssistantPayload, ChatMessage, ConfirmationPayload, FunctionalPayload } from "../types/chat";

export const TITLE_MAX_LENGTH = 300;

export interface FunctionalActions {
  onToggleCase: (caseId: string) => void;
  onToggleAll: (select: boolean) => void;
  onEditFirstTitle: (title: string) => void;
  onReject: () => void;
  onCreateSelected: () => void;
}

export interface MessageContentProps {
  message: ChatMessage;
  /** True while a turn is streaming in this conversation; blocks starting a new turn. */
  busy: boolean;
  onDecide: (requestId: string, approved: boolean) => void;
  functionalActions: (payloadIndex: number) => FunctionalActions;
}

const SOURCE_LABELS: Record<ChatSource, string> = {
  "azure-devops": "Azure DevOps",
  assistant: "Assistant",
};

export function sourceLabel(source: ChatSource): string {
  return SOURCE_LABELS[source];
}

export function MessageContent({ message, busy, onDecide, functionalActions }: MessageContentProps) {
  return (
    <div className="message-body">
      {message.text ? <div className="message-text">{message.text}</div> : null}
      {message.payloads.map((payload, index) => (
        <PayloadView
          key={payloadKey(payload, index)}
          payload={payload}
          busy={busy}
          onDecide={onDecide}
          actions={payload.kind === "functional" ? functionalActions(index) : undefined}
        />
      ))}
      {message.pending ? (
        <div className="message-status" role="status" aria-live="polite">
          <span className="typing-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>{message.status ?? "Working…"}</span>
        </div>
      ) : null}
      {message.interrupted ? <p className="message-interrupted">Response cancelled.</p> : null}
    </div>
  );
}

function payloadKey(payload: AssistantPayload, index: number): string {
  return payload.kind === "confirmation" ? `c-${payload.requestId}` : `${payload.kind}-${index}`;
}

function PayloadView({
  payload,
  busy,
  onDecide,
  actions,
}: {
  payload: AssistantPayload;
  busy: boolean;
  onDecide: (requestId: string, approved: boolean) => void;
  actions?: FunctionalActions;
}) {
  switch (payload.kind) {
    case "notice":
      return <Notice tone={payload.tone} message={payload.message} />;
    case "confirmation":
      return <ConfirmationCard payload={payload} onDecide={onDecide} />;
    case "functional":
      return actions ? <FunctionalCard payload={payload} busy={busy} actions={actions} /> : null;
  }
}

function Notice({ tone, message }: { tone: "error" | "info"; message: string }) {
  const Icon = tone === "error" ? AlertTriangle : Info;
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon size={16} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

const CONFIRMATION_STATE_TEXT: Record<Exclude<ConfirmationPayload["state"], "pending" | "submitting">, string> = {
  approved: "Approved once. The assistant will report the actual result.",
  denied: "Denied. No change was made by this request.",
  expired: "This request is no longer active. No decision was sent.",
  failed: "The decision could not be sent.",
};

function ConfirmationCard({
  payload,
  onDecide,
}: {
  payload: ConfirmationPayload;
  onDecide: (requestId: string, approved: boolean) => void;
}) {
  const open = payload.state === "pending" || payload.state === "submitting";
  const submitting = payload.state === "submitting";
  const closedState = open ? null : (payload.state as Exclude<ConfirmationPayload["state"], "pending" | "submitting">);
  return (
    <section className={`card confirm-card confirm-${payload.state}`} aria-label="Approval required">
      <header className="card-header">
        <ShieldAlert size={18} aria-hidden="true" />
        <div>
          <p className="card-eyebrow">Approval required</p>
          <h3 className="card-title">{payload.toolTitle}</h3>
        </div>
      </header>
      <p className="card-text">{payload.description}</p>
      {payload.details && payload.details.length > 0 ? (
        <ul className="confirm-details">
          {payload.details.map((detail, index) => (
            <li key={index}>{detail}</li>
          ))}
        </ul>
      ) : null}
      {closedState === null ? (
        <div className="card-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting}
            onClick={() => onDecide(payload.requestId, true)}
          >
            <Check size={16} aria-hidden="true" /> Approve once
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={submitting}
            onClick={() => onDecide(payload.requestId, false)}
          >
            <X size={16} aria-hidden="true" /> Deny
          </button>
          {submitting ? <span className="card-hint">Sending decision…</span> : null}
        </div>
      ) : (
        <p className={`card-outcome outcome-${closedState}`} role="status">
          {CONFIRMATION_STATE_TEXT[closedState]}
          {payload.error ? ` ${payload.error}` : ""}
        </p>
      )}
    </section>
  );
}

function FunctionalCard({
  payload,
  busy,
  actions,
}: {
  payload: FunctionalPayload;
  busy: boolean;
  actions: FunctionalActions;
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const open = payload.decision === "open";
  const selected = new Set(payload.selectedIds);
  const allSelected = payload.cases.length > 0 && selected.size === payload.cases.length;
  const trimmedTitle = draftTitle.trim();
  const titleValid = trimmedTitle.length > 0 && trimmedTitle.length <= TITLE_MAX_LENGTH;

  const startEdit = () => {
    setDraftTitle(payload.cases[0]?.title ?? "");
    setEditing(true);
  };
  const saveEdit = () => {
    if (!titleValid) return;
    actions.onEditFirstTitle(trimmedTitle);
    setEditing(false);
  };

  return (
    <section className={`card functional-card functional-${payload.decision}`} aria-label="Draft test cases">
      <header className="card-header">
        <ClipboardList size={18} aria-hidden="true" />
        <div>
          <p className="card-eyebrow">Draft test cases · not yet in Azure DevOps</p>
          <h3 className="card-title">
            {payload.cases.length} {payload.cases.length === 1 ? "case" : "cases"}
            {payload.storyIds.length > 0 ? ` for ${payload.storyIds.join(", ")}` : ""}
          </h3>
        </div>
      </header>
      {payload.answer ? <p className="card-text message-text">{payload.answer}</p> : null}

      {payload.cases.length > 0 ? (
        <>
          {open ? (
            <div className="functional-toolbar">
              <button type="button" className="btn btn-ghost btn-small" onClick={() => actions.onToggleAll(!allSelected)}>
                {allSelected ? "Deselect all" : "Select all"}
              </button>
              <span className="card-hint">
                {selected.size} of {payload.cases.length} selected
              </span>
            </div>
          ) : null}
          <ol className="case-list">
            {payload.cases.map((testCase, index) => {
              const isSelected = selected.has(testCase.id);
              const checkboxId = `case-${testCase.id}`;
              return (
                <li key={testCase.id} className={`case-item${isSelected ? " is-selected" : ""}`}>
                  <div className="case-head">
                    <label className="case-check" htmlFor={checkboxId}>
                      <input
                        id={checkboxId}
                        type="checkbox"
                        checked={isSelected}
                        disabled={!open}
                        onChange={() => actions.onToggleCase(testCase.id)}
                      />
                      {isSelected ? (
                        <CheckSquare size={18} aria-hidden="true" />
                      ) : (
                        <Square size={18} aria-hidden="true" />
                      )}
                      <span className="sr-only">Select case {index + 1}</span>
                    </label>
                    {index === 0 && editing ? (
                      <div className="title-edit">
                        <label className="sr-only" htmlFor="first-case-title">
                          First case title
                        </label>
                        <input
                          id="first-case-title"
                          className="input"
                          value={draftTitle}
                          maxLength={TITLE_MAX_LENGTH}
                          autoFocus
                          onChange={(event) => setDraftTitle(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              saveEdit();
                            } else if (event.key === "Escape") {
                              setEditing(false);
                            }
                          }}
                        />
                        <button type="button" className="btn btn-primary btn-small" disabled={!titleValid} onClick={saveEdit}>
                          Save
                        </button>
                        <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(false)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <h4 className="case-title">
                        {testCase.title}
                        {testCase.status === "edited" ? <span className="pill">Edited</span> : null}
                      </h4>
                    )}
                    {index === 0 && open && !editing ? (
                      <button type="button" className="icon-btn" aria-label="Edit first case title" onClick={startEdit}>
                        <Pencil size={15} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <dl className="case-meta">
                    <div>
                      <dt>Priority</dt>
                      <dd>{testCase.priority}</dd>
                    </div>
                    {testCase.storyReference ? (
                      <div>
                        <dt>Story</dt>
                        <dd>{testCase.storyReference}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {testCase.preconditions ? (
                    <p className="case-pre">
                      <strong>Preconditions:</strong> {testCase.preconditions}
                    </p>
                  ) : null}
                  <ol className="case-steps">
                    {testCase.steps.map((step, stepIndex) => (
                      <li key={stepIndex}>{step}</li>
                    ))}
                  </ol>
                  <p className="case-expected">
                    <strong>Expected:</strong> {testCase.expected}
                  </p>
                </li>
              );
            })}
          </ol>
        </>
      ) : null}

      {payload.error ? <Notice tone="error" message={payload.error} /> : null}

      {open && payload.cases.length > 0 ? (
        <div className="card-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || selected.size === 0 || editing}
            onClick={actions.onCreateSelected}
          >
            <Send size={16} aria-hidden="true" /> Create selected ({selected.size})
          </button>
          <button type="button" className="btn btn-secondary" disabled={editing} onClick={actions.onReject}>
            <X size={16} aria-hidden="true" /> Reject draft
          </button>
          {busy ? <span className="card-hint">Wait for the current response to finish.</span> : null}
        </div>
      ) : null}
      {payload.decision === "rejected" ? (
        <p className="card-outcome outcome-denied" role="status">
          Draft rejected. Nothing was sent to Azure DevOps.
        </p>
      ) : null}
      {payload.decision === "submitted" ? (
        <p className="card-outcome" role="status">
          Creation requested. Each Azure DevOps change still needs your approval.
        </p>
      ) : null}
    </section>
  );
}
