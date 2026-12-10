"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, Plus, Trash2, X, XCircle } from "lucide-react";
import type {
  D365Action,
  D365ActionKind,
  D365CaseResult,
  D365RunSummary,
  D365Script,
  D365TargetKind,
} from "../types/d365";
import { D365_ACTION_KINDS, D365_TARGET_KINDS } from "../types/d365";
import type { PickerSelection } from "../types/picker";
import { D365ClientError, d365Client, toCaseInputs, type D365Client } from "../lib/d365-client";

type Stage = "generating" | "review" | "running" | "summary";

interface D365RunPanelProps {
  open: boolean;
  selection: PickerSelection;
  onClose: () => void;
  client?: D365Client;
}

interface ReviewScript {
  script: D365Script;
  include: boolean;
}

const NO_TARGET: readonly D365ActionKind[] = ["navigate", "press"];

function describeError(error: unknown): string {
  if (error instanceof D365ClientError) {
    if (error.code === "not_configured") return `Dynamics 365 runs are not configured. ${error.message}`;
    return error.message;
  }
  return "Something went wrong.";
}

function blankAction(stepIndex: number): D365Action {
  return { stepIndex, description: "", kind: "click", target: { by: "role", role: "button", value: "" }, text: "" };
}

function withKind(action: D365Action, kind: D365ActionKind): D365Action {
  if (NO_TARGET.includes(kind)) return { ...action, kind, target: { by: "none", role: "", value: "" } };
  const target = action.target.by === "none" ? { by: "role" as const, role: "button", value: "" } : action.target;
  const text = kind === "click" || kind === "expectVisible" ? "" : action.text;
  return { ...action, kind, target, text };
}

function withTargetKind(action: D365Action, by: D365TargetKind): D365Action {
  if (by === "none") return { ...action, target: { by, role: "", value: "" } };
  return { ...action, target: { by, role: by === "role" ? action.target.role || "button" : "", value: action.target.value } };
}

export function D365RunPanel({ open, selection, onClose, client = d365Client }: D365RunPanelProps) {
  const [stage, setStage] = useState<Stage>("generating");
  const [error, setError] = useState<string | null>(null);
  const [scripts, setScripts] = useState<ReviewScript[]>([]);
  const [failures, setFailures] = useState<{ caseId: number; title: string; error: string }[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [status, setStatus] = useState("");
  const [results, setResults] = useState<Record<number, D365CaseResult>>({});
  const [currentCase, setCurrentCase] = useState<number | null>(null);
  const [summary, setSummary] = useState<D365RunSummary | null>(null);
  const [runErrors, setRunErrors] = useState<string[]>([]);
  const controllerRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const generate = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setStage("generating");
    setError(null);
    setScripts([]);
    setReviewed(false);
    const inputs = toCaseInputs(selection.cases);
    const skipped = selection.cases
      .filter((testCase) => testCase.error === null && testCase.steps.length === 0)
      .map((testCase) => ({ caseId: testCase.id, title: testCase.title, error: "The test case has no steps." }));
    try {
      if (inputs.length === 0) throw new D365ClientError("invalid_request", "None of the selected test cases has steps.");
      const response = await client.generate(inputs, controller.signal);
      if (controller.signal.aborted) return;
      const titles = new Map(inputs.map((input) => [input.id, input.title]));
      setScripts(response.scripts.map((script) => ({ script, include: true })));
      setFailures([
        ...skipped,
        ...response.failures.map((failure) => ({ ...failure, title: titles.get(failure.caseId) ?? "" })),
      ]);
      setStage("review");
    } catch (caught) {
      if (controller.signal.aborted) return;
      setFailures(skipped);
      setError(describeError(caught));
      setStage("review");
    }
  }, [client, selection]);

  useEffect(() => {
    if (!open) return;
    void generate();
    dialogRef.current?.focus();
    return () => controllerRef.current?.abort();
  }, [open, generate]);

  const close = useCallback(() => {
    if (stage === "running") return;
    controllerRef.current?.abort();
    onClose();
  }, [onClose, stage]);

  if (!open) return null;

  const updateAction = (scriptIndex: number, actionIndex: number, change: (action: D365Action) => D365Action) => {
    setReviewed(false);
    setScripts((previous) =>
      previous.map((item, index) =>
        index !== scriptIndex
          ? item
          : {
              ...item,
              script: {
                ...item.script,
                actions: item.script.actions.map((action, position) => (position === actionIndex ? change(action) : action)),
              },
            },
      ),
    );
  };

  const updateScript = (scriptIndex: number, change: (item: ReviewScript) => ReviewScript) => {
    setReviewed(false);
    setScripts((previous) => previous.map((item, index) => (index === scriptIndex ? change(item) : item)));
  };

  const selected = scripts.filter((item) => item.include && item.script.actions.length > 0).map((item) => item.script);

  const run = async () => {
    if (!reviewed || selected.length === 0) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setStage("running");
    setError(null);
    setResults({});
    setSummary(null);
    setRunErrors([]);
    setStatus("Starting…");
    try {
      await client.run(
        selected,
        (event) => {
          switch (event.type) {
            case "status":
              setStatus(event.status);
              break;
            case "case_start":
              setCurrentCase(event.caseId);
              break;
            case "action":
              setResults((previous) => {
                const existing = previous[event.caseId];
                const script = selected.find((item) => item.caseId === event.caseId);
                if (!script) return previous;
                const base: D365CaseResult = existing ?? {
                  caseId: script.caseId,
                  caseTitle: script.caseTitle,
                  caseRevision: script.caseRevision,
                  outcome: "notRun",
                  actions: [],
                };
                const actions = [...base.actions];
                actions[event.result.index] = event.result;
                return { ...previous, [event.caseId]: { ...base, actions } };
              });
              break;
            case "case_end":
              setResults((previous) => ({ ...previous, [event.result.caseId]: event.result }));
              setCurrentCase(null);
              break;
            case "summary":
              setSummary(event.summary);
              break;
            case "error":
              setRunErrors((previous) => [...previous, event.message]);
              break;
            case "done":
              break;
          }
        },
        controller.signal,
      );
    } catch (caught) {
      if (!controller.signal.aborted) setError(describeError(caught));
    } finally {
      setCurrentCase(null);
      setStage("summary");
    }
  };

  const cancelRun = () => controllerRef.current?.abort();

  return (
    <div className="picker-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div
        ref={dialogRef}
        className="picker d365-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="d365-title"
        aria-busy={stage === "generating" || stage === "running"}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
        }}
      >
        <header className="picker-header">
          <div className="picker-heading">
            <h2 id="d365-title">
              {stage === "generating"
                ? "Generating scripts"
                : stage === "review"
                  ? "Review scripts"
                  : stage === "running"
                    ? "Running in Microsoft Edge"
                    : "Run results"}
            </h2>
            <p className="picker-breadcrumb">
              {selection.suiteName} ({selection.project})
            </p>
          </div>
          {stage !== "running" ? (
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
              <X size={18} aria-hidden="true" />
            </button>
          ) : null}
        </header>

        <div className="notice notice-info picker-limits" role="note">
          <Info size={16} aria-hidden="true" />
          <span>
            Scripts are generated by the assistant from the test steps and must be reviewed before they run. They run
            locally in a dedicated Edge profile against the configured Dynamics 365 app, and are deleted after the run.
            Results and failure screenshots stay on this computer.
          </span>
        </div>

        {error ? (
          <div className="notice notice-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="picker-body">
          {stage === "generating" ? (
            <p className="picker-status" role="status">
              <Loader2 size={16} className="spin" aria-hidden="true" /> Generating one script per test case…
            </p>
          ) : null}

          {stage === "review" ? (
            <>
              {failures.length > 0 ? (
                <div className="notice notice-warning" role="status">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <ul className="d365-failures">
                    {failures.map((failure) => (
                      <li key={failure.caseId}>
                        #{failure.caseId} {failure.title}: {failure.error}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <ul className="picker-preview">
                {scripts.map((item, scriptIndex) => (
                  <li key={item.script.caseId} className="picker-case">
                    <div className="picker-case-header">
                      <label className="picker-check">
                        <input
                          type="checkbox"
                          checked={item.include}
                          onChange={(event) => updateScript(scriptIndex, (current) => ({ ...current, include: event.target.checked }))}
                        />
                        <span className="picker-item-label">{item.script.caseTitle}</span>
                      </label>
                      <span className="picker-item-detail">
                        #{item.script.caseId} · rev {item.script.caseRevision}
                      </span>
                    </div>
                    {item.script.notes ? <p className="picker-case-warning">Reviewer notes: {item.script.notes}</p> : null}
                    <ol className="d365-actions">
                      {item.script.actions.map((action, actionIndex) => (
                        <ActionEditor
                          key={actionIndex}
                          action={action}
                          label={`Case ${item.script.caseId} action ${actionIndex + 1}`}
                          onChange={(change) => updateAction(scriptIndex, actionIndex, change)}
                          onRemove={() =>
                            updateScript(scriptIndex, (current) => ({
                              ...current,
                              script: {
                                ...current.script,
                                actions: current.script.actions.filter((_, position) => position !== actionIndex),
                              },
                            }))
                          }
                        />
                      ))}
                    </ol>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() =>
                        updateScript(scriptIndex, (current) => ({
                          ...current,
                          script: {
                            ...current.script,
                            actions: [
                              ...current.script.actions,
                              blankAction(current.script.actions.at(-1)?.stepIndex ?? 1),
                            ],
                          },
                        }))
                      }
                    >
                      <Plus size={14} aria-hidden="true" /> Add action
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          {stage === "running" || stage === "summary" ? (
            <>
              {stage === "running" ? (
                <p className="picker-status" role="status">
                  <Loader2 size={16} className="spin" aria-hidden="true" /> {status}
                </p>
              ) : null}
              {summary ? (
                <div className={`notice ${summary.failed > 0 || summary.cancelled ? "notice-warning" : "notice-info"}`} role="status">
                  <Info size={16} aria-hidden="true" />
                  <span>
                    {summary.cancelled ? "Run cancelled. " : ""}
                    {summary.passed} passed, {summary.failed} failed, {summary.notRun} not run. Results are saved in{" "}
                    <code>{summary.resultsDir}</code>.{" "}
                    {summary.scriptsDeleted ? "The generated scripts were deleted." : "The generated scripts could not be deleted."}{" "}
                    Results were not recorded in Azure DevOps: the Azure DevOps tools in use cannot create test runs.
                  </span>
                </div>
              ) : null}
              {runErrors.map((message) => (
                <div key={message} className="notice notice-error" role="alert">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>{message}</span>
                </div>
              ))}
              <ul className="picker-preview">
                {selected.map((script) => {
                  const result = results[script.caseId];
                  const outcome = result?.outcome ?? "notRun";
                  const running = currentCase === script.caseId;
                  return (
                    <li key={script.caseId} className={`picker-case d365-result is-${running ? "running" : outcome}`}>
                      <div className="picker-case-header">
                        <span className="picker-item-label">
                          {running ? (
                            <Loader2 size={14} className="spin" aria-hidden="true" />
                          ) : outcome === "passed" ? (
                            <CheckCircle2 size={14} aria-hidden="true" />
                          ) : outcome === "failed" ? (
                            <XCircle size={14} aria-hidden="true" />
                          ) : null}{" "}
                          {script.caseTitle}
                        </span>
                        <span className="picker-item-detail">
                          #{script.caseId} · {running ? "running" : outcome === "notRun" ? "not run" : outcome}
                        </span>
                      </div>
                      {result?.error ? <p className="picker-case-error">{result.error}</p> : null}
                      {result?.screenshot ? <p className="picker-item-detail">Screenshot: {result.screenshot}</p> : null}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </div>

        <footer className="picker-footer">
          {stage === "review" ? (
            <>
              <label className="picker-check d365-approval">
                <input
                  type="checkbox"
                  checked={reviewed}
                  disabled={selected.length === 0}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                <span>I reviewed these scripts and approve running them in Microsoft Edge.</span>
              </label>
              <button type="button" className="btn btn-ghost" onClick={() => void generate()}>
                Regenerate
              </button>
              <button type="button" className="btn btn-primary" disabled={!reviewed || selected.length === 0} onClick={() => void run()}>
                Run {selected.length} script{selected.length === 1 ? "" : "s"}
              </button>
            </>
          ) : null}
          {stage === "running" ? (
            <button type="button" className="btn btn-ghost" onClick={cancelRun}>
              Cancel run
            </button>
          ) : null}
          {stage === "summary" ? (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setReviewed(false);
                  setStage("review");
                }}
              >
                Back to review
              </button>
              <button type="button" className="btn btn-primary" onClick={close}>
                Close
              </button>
            </>
          ) : null}
        </footer>
      </div>
    </div>
  );
}

interface ActionEditorProps {
  action: D365Action;
  label: string;
  onChange: (change: (action: D365Action) => D365Action) => void;
  onRemove: () => void;
}

function ActionEditor({ action, label, onChange, onRemove }: ActionEditorProps) {
  const hasTarget = !NO_TARGET.includes(action.kind);
  const hasText = action.kind !== "click" && action.kind !== "expectVisible";
  return (
    <li className="d365-action">
      <div className="d365-action-row">
        <span className="picker-item-detail">Step {action.stepIndex}</span>
        <select
          aria-label={`${label} kind`}
          value={action.kind}
          onChange={(event) => onChange((current) => withKind(current, event.target.value as D365ActionKind))}
        >
          {D365_ACTION_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </select>
        {hasTarget ? (
          <>
            <select
              aria-label={`${label} target type`}
              value={action.target.by}
              onChange={(event) => onChange((current) => withTargetKind(current, event.target.value as D365TargetKind))}
            >
              {D365_TARGET_KINDS.filter((by) => by !== "none").map((by) => (
                <option key={by} value={by}>
                  {by}
                </option>
              ))}
            </select>
            {action.target.by === "role" ? (
              <input
                aria-label={`${label} role`}
                className="d365-role"
                value={action.target.role}
                onChange={(event) =>
                  onChange((current) => ({ ...current, target: { ...current.target, role: event.target.value.trim() } }))
                }
              />
            ) : null}
            <input
              aria-label={`${label} target`}
              placeholder="Name, label or text"
              value={action.target.value}
              onChange={(event) =>
                onChange((current) => ({ ...current, target: { ...current.target, value: event.target.value } }))
              }
            />
          </>
        ) : null}
        {hasText ? (
          <input
            aria-label={`${label} value`}
            placeholder={action.kind === "navigate" ? "/relative/path" : action.kind === "press" ? "Key" : "Value"}
            value={action.text}
            onChange={(event) => onChange((current) => ({ ...current, text: event.target.value }))}
          />
        ) : null}
        <button type="button" className="icon-btn" aria-label={`Remove ${label}`} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      <input
        className="d365-description"
        aria-label={`${label} description`}
        placeholder="Description"
        value={action.description}
        onChange={(event) => onChange((current) => ({ ...current, description: event.target.value }))}
      />
    </li>
  );
}
