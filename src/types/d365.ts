export const D365_ACTION_KINDS = [
  "navigate",
  "click",
  "fill",
  "select",
  "press",
  "expectVisible",
  "expectText",
] as const;
export type D365ActionKind = (typeof D365_ACTION_KINDS)[number];

export const D365_TARGET_KINDS = ["role", "label", "text", "placeholder", "none"] as const;
export type D365TargetKind = (typeof D365_TARGET_KINDS)[number];

export interface D365Target {
  by: D365TargetKind;
  /** ARIA role; only for `by: "role"`, otherwise empty. */
  role: string;
  /** Accessible name, label, visible text or placeholder; empty for `by: "none"`. */
  value: string;
}

/**
 * One reviewed browser action. Scripts are data, not code: the runner maps each
 * action to a fixed browser operation, so nothing generated is ever evaluated.
 */
export interface D365Action {
  /** 1-based test case step this action belongs to; 0 for setup. */
  stepIndex: number;
  description: string;
  kind: D365ActionKind;
  target: D365Target;
  /** Relative path (navigate), value (fill), option label (select), key (press) or expected text (expectText). */
  text: string;
}

export interface D365Script {
  caseId: number;
  caseTitle: string;
  caseRevision: number;
  actions: D365Action[];
  /** Assumptions or open questions the reviewer should check. */
  notes: string;
}

/** Test case content sent for script generation. */
export interface D365CaseInput {
  id: number;
  title: string;
  revision: number;
  steps: { index: number; action: string; expected: string }[];
  warnings: string[];
}

export type D365ErrorCode = "invalid_request" | "not_configured" | "busy" | "generation_failed" | "unavailable";

export interface D365ErrorResponse {
  ok: false;
  code: D365ErrorCode;
  error: string;
}

export interface D365GenerateResponse {
  ok: true;
  scripts: D365Script[];
  /** Cases whose script could not be generated; nothing is invented for them. */
  failures: { caseId: number; error: string }[];
}

export type D365ActionOutcome = "passed" | "failed" | "notRun";
export type D365CaseOutcome = "passed" | "failed" | "notRun";

export interface D365ActionResult {
  index: number;
  stepIndex: number;
  kind: D365ActionKind;
  description: string;
  outcome: D365ActionOutcome;
  error?: string;
  durationMs: number;
}

export interface D365CaseResult {
  caseId: number;
  caseTitle: string;
  caseRevision: number;
  outcome: D365CaseOutcome;
  error?: string;
  /** File name of the failure screenshot inside the run's results folder. */
  screenshot?: string;
  actions: D365ActionResult[];
}

export interface D365RunSummary {
  runId: string;
  resultsDir: string;
  passed: number;
  failed: number;
  notRun: number;
  scriptsDeleted: boolean;
  cancelled: boolean;
}

export type D365RunEvent =
  | { type: "status"; status: string }
  | { type: "case_start"; caseId: number }
  | { type: "action"; caseId: number; result: D365ActionResult }
  | { type: "case_end"; result: D365CaseResult }
  | { type: "summary"; summary: D365RunSummary }
  | { type: "error"; message: string }
  | { type: "done" };
