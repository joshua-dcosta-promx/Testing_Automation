export type PickerLevel = "projects" | "plans" | "suites" | "cases" | "steps";

export interface PickerProject {
  id: string;
  name: string;
  description: string;
}

export interface PickerPlan {
  id: number;
  name: string;
  state: string;
}

export interface PickerSuite {
  id: number;
  name: string;
  /** Null when the suite is a root, or when its parent arrived on another page. */
  parentSuiteId: number | null;
  depth: number;
}

export interface PickerCaseRef {
  id: number;
  name: string;
}

export type PickerStepKind = "step" | "sharedSteps";

export interface PickerStep {
  index: number;
  kind: PickerStepKind;
  action: string;
  expected: string;
  /** Work item ID of the referenced shared steps; only for kind "sharedSteps". */
  sharedStepsId?: number;
}

export interface PickerCaseDetail {
  id: number;
  title: string;
  revision: number;
  priority: number | null;
  steps: PickerStep[];
  /** Notes about content that was not expanded (shared steps, parameters). */
  warnings: string[];
  /** Set when the steps could not be read safely; the case must not be used. */
  error: string | null;
}

export type PickerRequest =
  | { level: "projects" }
  | { level: "plans"; project: string }
  | { level: "suites"; project: string; planId: number }
  | { level: "cases"; project: string; planId: number; suiteId: number }
  | { level: "steps"; project: string; ids: number[] };

export type PickerResponse =
  | { ok: true; level: "projects"; items: PickerProject[] }
  | { ok: true; level: "plans"; items: PickerPlan[] }
  | { ok: true; level: "suites"; items: PickerSuite[] }
  | { ok: true; level: "cases"; items: PickerCaseRef[]; truncated: boolean; limit: number }
  | { ok: true; level: "steps"; items: PickerCaseDetail[] };

export type PickerErrorCode =
  | "invalid_request"
  | "not_configured"
  | "timeout"
  | "upstream_error"
  | "unexpected_response"
  | "unsafe_server"
  | "unavailable";

export interface PickerErrorResponse {
  ok: false;
  code: PickerErrorCode;
  error: string;
}

/** Selection handed to the later reviewed-execution phase. */
export interface PickerSelection {
  project: string;
  planId: number;
  planName: string;
  suiteId: number;
  suiteName: string;
  cases: PickerCaseDetail[];
}
