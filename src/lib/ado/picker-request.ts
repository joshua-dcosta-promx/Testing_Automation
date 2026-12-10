import type { PickerRequest } from "../../types/picker";
import { STEPS_BATCH_LIMIT, isValidId, isValidProject } from "./picker-allowlist";
import { PickerError } from "./picker-errors";

export const PICKER_BODY_LIMIT_BYTES = 4_096;

const KEYS_BY_LEVEL: Record<PickerRequest["level"], readonly string[]> = {
  projects: ["level"],
  plans: ["level", "project"],
  suites: ["level", "project", "planId"],
  cases: ["level", "project", "planId", "suiteId"],
  steps: ["level", "project", "ids"],
};

function invalid(message: string): never {
  throw new PickerError("invalid_request", message);
}

export function parsePickerRequest(body: unknown): PickerRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid("Request body must be a JSON object.");
  const record = body as Record<string, unknown>;
  const level = record.level;
  if (typeof level !== "string" || !Object.prototype.hasOwnProperty.call(KEYS_BY_LEVEL, level)) {
    invalid("level must be projects, plans, suites, cases or steps.");
  }
  const keys = KEYS_BY_LEVEL[level as PickerRequest["level"]];
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) invalid(`Field "${key}" is not allowed for level ${level}.`);
  }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) invalid(`Field "${key}" is required for level ${level}.`);
  }
  if (level === "projects") return { level };

  const project = record.project;
  if (!isValidProject(project)) invalid("project must be a project name or ID of 1-64 characters.");
  if (level === "plans") return { level, project };

  if (level === "steps") {
    const ids = record.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > STEPS_BATCH_LIMIT || !ids.every(isValidId)) {
      invalid(`ids must be 1-${STEPS_BATCH_LIMIT} test case IDs.`);
    }
    if (new Set(ids).size !== ids.length) invalid("ids must not contain duplicates.");
    return { level, project, ids: [...ids] };
  }

  const planId = record.planId;
  if (!isValidId(planId)) invalid("planId must be a positive integer.");
  if (level === "suites") return { level, project, planId };

  const suiteId = record.suiteId;
  if (!isValidId(suiteId)) invalid("suiteId must be a positive integer.");
  return { level: "cases", project, planId, suiteId };
}
