"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronLeft, Info, Loader2, X } from "lucide-react";
import type {
  PickerCaseDetail,
  PickerCaseRef,
  PickerPlan,
  PickerProject,
  PickerSelection,
  PickerSuite,
} from "../types/picker";
import { PickerClientError, pickerClient, type PickerClient } from "../lib/picker-client";

type Stage = "projects" | "plans" | "suites" | "cases" | "preview";

const STAGE_TITLES: Record<Stage, string> = {
  projects: "Choose a project",
  plans: "Choose a test plan",
  suites: "Choose a test suite",
  cases: "Choose test cases",
  preview: "Review steps",
};

interface TestCasePickerProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (selection: PickerSelection) => void;
  client?: PickerClient;
}

function describeError(error: unknown): string {
  if (error instanceof PickerClientError) {
    if (error.code === "not_configured") return `The picker is not configured. ${error.message}`;
    return error.message;
  }
  return "Something went wrong while loading from Azure DevOps.";
}

export function TestCasePicker({ open, onClose, onConfirm, client = pickerClient }: TestCasePickerProps) {
  const [stage, setStage] = useState<Stage>("projects");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const [projects, setProjects] = useState<PickerProject[]>([]);
  const [plans, setPlans] = useState<PickerPlan[]>([]);
  const [suites, setSuites] = useState<PickerSuite[]>([]);
  const [cases, setCases] = useState<PickerCaseRef[]>([]);
  const [truncation, setTruncation] = useState<{ truncated: boolean; limit: number }>({ truncated: false, limit: 0 });
  const [details, setDetails] = useState<PickerCaseDetail[]>([]);

  const [project, setProject] = useState<PickerProject | null>(null);
  const [plan, setPlan] = useState<PickerPlan | null>(null);
  const [suite, setSuite] = useState<PickerSuite | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());

  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  /** Runs one load; anything a superseded load returns later is ignored. */
  const load = useCallback(async <T,>(task: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    setLoading(true);
    setError(null);
    try {
      const value = await task(controller.signal);
      if (generation === generationRef.current) apply(value);
    } catch (caught) {
      if (generation === generationRef.current && !controller.signal.aborted) setError(describeError(caught));
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, []);

  const cancelLoad = useCallback(() => {
    generationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
  }, []);

  const reset = useCallback(() => {
    cancelLoad();
    setStage("projects");
    setError(null);
    setFilter("");
    setProjects([]);
    setProject(null);
    setPlan(null);
    setSuite(null);
    setChecked(new Set());
    setDetails([]);
  }, [cancelLoad]);

  // The first request (and any sign-in) only happens when the user opens the picker.
  useEffect(() => {
    if (!open) return;
    reset();
    void load((signal) => client.listProjects(signal), setProjects);
    dialogRef.current?.focus();
    return cancelLoad;
  }, [open, client, load, reset, cancelLoad]);

  const close = useCallback(() => {
    cancelLoad();
    onClose();
  }, [cancelLoad, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  if (!open) return null;

  const chooseProject = (next: PickerProject) => {
    setProject(next);
    setFilter("");
    setStage("plans");
    setPlans([]);
    void load((signal) => client.listPlans(next.name, signal), setPlans);
  };

  const choosePlan = (next: PickerPlan) => {
    if (!project) return;
    setPlan(next);
    setFilter("");
    setStage("suites");
    setSuites([]);
    void load((signal) => client.listSuites(project.name, next.id, signal), setSuites);
  };

  const chooseSuite = (next: PickerSuite) => {
    if (!project || !plan) return;
    setSuite(next);
    setFilter("");
    setStage("cases");
    setCases([]);
    setChecked(new Set());
    void load(
      (signal) => client.listCases(project.name, plan.id, next.id, signal),
      (listing) => {
        setCases(listing.items);
        setTruncation({ truncated: listing.truncated, limit: listing.limit });
        setChecked(new Set(listing.items.map((item) => item.id)));
      },
    );
  };

  const loadSteps = () => {
    if (!project || checked.size === 0) return;
    const ids = cases.filter((item) => checked.has(item.id)).map((item) => item.id);
    setStage("preview");
    setDetails([]);
    void load((signal) => client.getCaseDetails(project.name, ids, signal), setDetails);
  };

  const back = () => {
    cancelLoad();
    setError(null);
    setFilter("");
    if (stage === "plans") setStage("projects");
    else if (stage === "suites") setStage("plans");
    else if (stage === "cases") setStage("suites");
    else if (stage === "preview") setStage("cases");
    if (stage === "plans" && projects.length === 0) {
      void load((signal) => client.listProjects(signal), setProjects);
    }
  };

  const toggle = (id: number) => {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const usable = details.filter((detail) => detail.error === null);
  const confirm = () => {
    if (!project || !plan || !suite || usable.length === 0) return;
    onConfirm({
      project: project.name,
      planId: plan.id,
      planName: plan.name,
      suiteId: suite.id,
      suiteName: suite.name,
      cases: usable,
    });
    close();
  };

  const needle = filter.trim().toLowerCase();
  const matches = (text: string) => needle === "" || text.toLowerCase().includes(needle);
  const breadcrumb = [project?.name, plan?.name, suite?.name].filter(Boolean).join(" › ");

  return (
    <div className="picker-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div
        ref={dialogRef}
        className="picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-title"
        aria-busy={loading}
        tabIndex={-1}
      >
        <header className="picker-header">
          {stage !== "projects" ? (
            <button type="button" className="icon-btn" aria-label="Back" onClick={back}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
          ) : null}
          <div className="picker-heading">
            <h2 id="picker-title">{STAGE_TITLES[stage]}</h2>
            {breadcrumb ? <p className="picker-breadcrumb">{breadcrumb}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label="Close picker" onClick={close}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="notice notice-info picker-limits" role="note">
          <Info size={16} aria-hidden="true" />
          <span>
            Read-only access to Azure DevOps. A Microsoft sign-in window may open the first time. Shared steps and
            parameters are shown but not expanded.
          </span>
        </div>

        {error ? (
          <div className="notice notice-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        {stage !== "preview" && stage !== "cases" ? (
          <input
            className="picker-filter"
            type="search"
            placeholder="Filter"
            aria-label="Filter list"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        ) : null}

        <div className="picker-body">
          {loading ? (
            <p className="picker-status" role="status">
              <Loader2 size={16} className="spin" aria-hidden="true" /> Loading from Azure DevOps…
            </p>
          ) : null}

          {!loading && stage === "projects" ? (
            <PickList
              items={projects.filter((item) => matches(item.name))}
              empty="No projects found."
              label={(item) => item.name}
              detail={(item) => item.description}
              onPick={chooseProject}
            />
          ) : null}

          {!loading && stage === "plans" ? (
            <PickList
              items={plans.filter((item) => matches(item.name))}
              empty="No active test plans in this project."
              label={(item) => item.name}
              detail={(item) => `Plan ${item.id}${item.state ? ` · ${item.state}` : ""}`}
              onPick={choosePlan}
            />
          ) : null}

          {!loading && stage === "suites" ? (
            <PickList
              items={suites.filter((item) => matches(item.name))}
              empty="No test suites in this plan."
              label={(item) => item.name}
              detail={(item) => `Suite ${item.id}`}
              indent={(item) => (needle ? 0 : item.depth)}
              onPick={chooseSuite}
            />
          ) : null}

          {!loading && stage === "cases" ? (
            <>
              {truncation.truncated ? (
                <div className="notice notice-warning" role="status">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>This suite has more than {truncation.limit} test cases; only the first {truncation.limit} are listed.</span>
                </div>
              ) : null}
              {cases.length === 0 ? (
                <p className="picker-status">No test cases in this suite.</p>
              ) : (
                <>
                  <div className="picker-bulk">
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => setChecked(new Set(cases.map((item) => item.id)))}>
                      Select all
                    </button>
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => setChecked(new Set())}>
                      Clear
                    </button>
                    <span className="picker-count">
                      {checked.size} of {cases.length} selected
                    </span>
                  </div>
                  <ul className="picker-list">
                    {cases.map((item) => (
                      <li key={item.id}>
                        <label className="picker-check">
                          <input type="checkbox" checked={checked.has(item.id)} onChange={() => toggle(item.id)} />
                          <span className="picker-item-label">{item.name}</span>
                          <span className="picker-item-detail">#{item.id}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          ) : null}

          {!loading && stage === "preview" ? (
            <ul className="picker-preview">
              {details.map((detail) => (
                <li key={detail.id} className={`picker-case${detail.error ? " has-error" : ""}`}>
                  <div className="picker-case-header">
                    <strong>
                      #{detail.id} {detail.title}
                    </strong>
                    <span className="picker-item-detail">
                      Rev {detail.revision}
                      {detail.priority !== null ? ` · Priority ${detail.priority}` : ""}
                    </span>
                  </div>
                  {detail.error ? (
                    <p className="picker-case-error" role="alert">
                      {detail.error} This case cannot be used.
                    </p>
                  ) : null}
                  {detail.warnings.map((warning) => (
                    <p key={warning} className="picker-case-warning">
                      <AlertTriangle size={14} aria-hidden="true" /> {warning}
                    </p>
                  ))}
                  {detail.steps.length > 0 ? (
                    <ol className="picker-steps">
                      {detail.steps.map((step) => (
                        <li key={step.index} className={step.kind === "sharedSteps" ? "is-shared" : undefined}>
                          <span className="picker-step-action">{step.action || "(no action)"}</span>
                          {step.expected ? <span className="picker-step-expected">Expected: {step.expected}</span> : null}
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <footer className="picker-footer">
          <button type="button" className="btn btn-ghost" onClick={close}>
            Cancel
          </button>
          {stage === "cases" ? (
            <button type="button" className="btn btn-primary" disabled={loading || checked.size === 0} onClick={loadSteps}>
              Load steps ({checked.size})
            </button>
          ) : null}
          {stage === "preview" ? (
            <button type="button" className="btn btn-primary" disabled={loading || usable.length === 0} onClick={confirm}>
              Use {usable.length} test case{usable.length === 1 ? "" : "s"}
            </button>
          ) : null}
        </footer>
      </div>
    </div>
  );
}

interface PickListProps<T extends { id: number | string }> {
  items: T[];
  empty: string;
  label: (item: T) => string;
  detail?: (item: T) => string;
  indent?: (item: T) => number;
  onPick: (item: T) => void;
}

function PickList<T extends { id: number | string }>({ items, empty, label, detail, indent, onPick }: PickListProps<T>) {
  if (items.length === 0) return <p className="picker-status">{empty}</p>;
  return (
    <ul className="picker-list">
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            className="picker-option"
            style={indent ? { paddingLeft: `${12 + Math.min(indent(item), 8) * 16}px` } : undefined}
            onClick={() => onPick(item)}
          >
            <span className="picker-item-label">{label(item)}</span>
            {detail?.(item) ? <span className="picker-item-detail">{detail(item)}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
