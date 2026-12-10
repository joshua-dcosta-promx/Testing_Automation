import { PickerError } from "./picker-errors";

/** Fixed page size for core_list_projects (top/skip pagination). */
export const PROJECT_PAGE_SIZE = 100;
/** Maximum work item IDs per wit_work_item get_batch call. */
export const STEPS_BATCH_LIMIT = 200;
export const PROJECT_NAME_MAX_LENGTH = 64;
const CONTINUATION_TOKEN_MAX_LENGTH = 2048;
const MAX_ID = 2_147_483_647;
const MAX_SKIP = 1_000_000;

export const STEP_FIELDS = [
  "System.Id",
  "System.WorkItemType",
  "System.Title",
  "System.Rev",
  "Microsoft.VSTS.Common.Priority",
  "Microsoft.VSTS.TCM.Steps",
] as const;

export const ALLOWED_TOOL_NAMES = ["core_list_projects", "testplan", "wit_work_item"] as const;
export type AllowedToolName = (typeof ALLOWED_TOOL_NAMES)[number];

export interface AllowedCall {
  name: AllowedToolName;
  arguments: Record<string, unknown>;
}

function reject(message: string): never {
  throw new PickerError("invalid_request", message);
}

function hasKey(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function isValidId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ID;
}

export function isValidProject(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= PROJECT_NAME_MAX_LENGTH &&
    value.trim() === value &&
    // No control characters; the server URL-encodes the value itself.
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function isValidToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= CONTINUATION_TOKEN_MAX_LENGTH &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function assertKeys(args: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) {
    if (!hasKey(args, key)) reject(`Missing argument "${key}".`);
  }
  for (const key of Object.keys(args)) {
    if (!required.includes(key) && !optional.includes(key)) reject(`Argument "${key}" is not allowed.`);
  }
}

/**
 * Throws unless the call is one of the exact read-only operations the picker
 * is allowed to make. Every call passes through here before reaching the server.
 */
export function assertAllowedCall(name: unknown, args: unknown): asserts args is Record<string, unknown> {
  if (typeof name !== "string" || !(ALLOWED_TOOL_NAMES as readonly string[]).includes(name)) {
    reject(`Tool "${String(name)}" is not allowed.`);
  }
  if (!isPlainObject(args)) reject("Tool arguments must be an object.");

  if (name === "core_list_projects") {
    assertKeys(args, ["stateFilter", "top", "skip"]);
    if (args.stateFilter !== "wellFormed") reject("stateFilter must be wellFormed.");
    if (args.top !== PROJECT_PAGE_SIZE) reject(`top must be ${PROJECT_PAGE_SIZE}.`);
    if (
      typeof args.skip !== "number" ||
      !Number.isInteger(args.skip) ||
      args.skip < 0 ||
      args.skip > MAX_SKIP ||
      args.skip % PROJECT_PAGE_SIZE !== 0
    ) {
      reject("skip must be a non-negative multiple of the page size.");
    }
    return;
  }

  if (name === "testplan") {
    const optional = ["continuationToken"];
    switch (args.action) {
      case "list_plans":
        assertKeys(args, ["action", "project", "filterActivePlans"], optional);
        if (args.filterActivePlans !== true) reject("filterActivePlans must be true.");
        break;
      case "list_suites":
        assertKeys(args, ["action", "project", "planId"], optional);
        if (!isValidId(args.planId)) reject("planId is invalid.");
        break;
      case "list_cases":
        assertKeys(args, ["action", "project", "planId", "suiteId"], optional);
        if (!isValidId(args.planId)) reject("planId is invalid.");
        if (!isValidId(args.suiteId)) reject("suiteId is invalid.");
        break;
      default:
        reject("testplan action is not allowed.");
    }
    if (!isValidProject(args.project)) reject("project is invalid.");
    if (hasKey(args, "continuationToken") && !isValidToken(args.continuationToken)) {
      reject("continuationToken is invalid.");
    }
    return;
  }

  // wit_work_item: only get_batch with an explicit project and the fixed field list.
  assertKeys(args, ["action", "project", "ids", "fields"]);
  if (args.action !== "get_batch") reject("wit_work_item action is not allowed.");
  if (!isValidProject(args.project)) reject("project is invalid.");
  const ids = args.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > STEPS_BATCH_LIMIT || !ids.every(isValidId)) {
    reject(`ids must be 1-${STEPS_BATCH_LIMIT} valid work item IDs.`);
  }
  if (new Set(ids).size !== ids.length) reject("ids must not contain duplicates.");
  const fields = args.fields;
  if (
    !Array.isArray(fields) ||
    fields.length !== STEP_FIELDS.length ||
    !fields.every((field, index) => field === STEP_FIELDS[index])
  ) {
    reject("fields must be the fixed step field list.");
  }
}

export const pickerCalls = {
  listProjects(skip: number): AllowedCall {
    return { name: "core_list_projects", arguments: { stateFilter: "wellFormed", top: PROJECT_PAGE_SIZE, skip } };
  },
  listPlans(project: string, continuationToken?: string): AllowedCall {
    return {
      name: "testplan",
      arguments: withToken({ action: "list_plans", project, filterActivePlans: true }, continuationToken),
    };
  },
  listSuites(project: string, planId: number, continuationToken?: string): AllowedCall {
    return { name: "testplan", arguments: withToken({ action: "list_suites", project, planId }, continuationToken) };
  },
  listCases(project: string, planId: number, suiteId: number, continuationToken?: string): AllowedCall {
    return {
      name: "testplan",
      arguments: withToken({ action: "list_cases", project, planId, suiteId }, continuationToken),
    };
  },
  getSteps(project: string, ids: number[]): AllowedCall {
    return { name: "wit_work_item", arguments: { action: "get_batch", project, ids, fields: [...STEP_FIELDS] } };
  },
};

function withToken(args: Record<string, unknown>, token: string | undefined): Record<string, unknown> {
  return token === undefined ? args : { ...args, continuationToken: token };
}

export interface ToolMetadata {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null;
}

/**
 * Confirms the server exposes every allowed tool and marks each one read-only
 * and non-destructive. The picker refuses to call a server that fails this check.
 */
export function verifyReadOnlyTools(tools: readonly ToolMetadata[]): void {
  for (const name of ALLOWED_TOOL_NAMES) {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) {
      throw new PickerError("unsafe_server", `The Azure DevOps MCP server does not provide the "${name}" tool.`);
    }
    if (tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true) {
      throw new PickerError("unsafe_server", `The Azure DevOps MCP server does not mark "${name}" as read-only.`);
    }
  }
}
