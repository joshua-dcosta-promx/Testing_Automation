import type {
  D365Action,
  D365ActionKind,
  D365CaseInput,
  D365Script,
  D365Target,
  D365TargetKind,
} from "../../types/d365";
import { D365_ACTION_KINDS, D365_TARGET_KINDS } from "../../types/d365";

export const D365_LIMITS = {
  actionsPerScript: 150,
  description: 300,
  targetValue: 300,
  text: 500,
  notes: 2000,
  stepIndex: 100,
  caseTitle: 300,
  caseSteps: 100,
  caseStepText: 1000,
  caseWarnings: 20,
  caseWarning: 500,
} as const;

/** ARIA roles a target may use; the list covers the controls of model-driven apps. */
export const D365_ROLES = [
  "alert",
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "combobox",
  "dialog",
  "grid",
  "gridcell",
  "heading",
  "img",
  "link",
  "list",
  "listbox",
  "listitem",
  "menu",
  "menuitem",
  "menuitemcheckbox",
  "option",
  "radio",
  "region",
  "row",
  "rowheader",
  "searchbox",
  "spinbutton",
  "switch",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "tree",
  "treeitem",
] as const;

export const D365_PRESS_KEYS = [
  "Enter",
  "Tab",
  "Escape",
  "ArrowDown",
  "ArrowUp",
  "Control+s",
  "Alt+n",
] as const;

const KINDS_WITHOUT_TARGET: readonly D365ActionKind[] = ["navigate", "press"];
const KINDS_WITHOUT_TEXT: readonly D365ActionKind[] = ["click", "expectVisible"];
const KINDS_REQUIRING_TEXT: readonly D365ActionKind[] = ["select", "expectText"];

export class D365ScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "D365ScriptError";
  }
}

/**
 * Strict structured-output schema for one generated script. Strict providers
 * require every property; limits and cross-field rules are enforced by
 * {@link validateActions} because strict schemas cannot express them.
 */
export const D365_GENERATION_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["actions", "notes"],
  properties: {
    actions: {
      type: "array",
      description: `Ordered browser actions (1 to ${D365_LIMITS.actionsPerScript}).`,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["stepIndex", "description", "kind", "target", "text"],
        properties: {
          stepIndex: { type: "integer", description: "1-based test case step the action implements; 0 for setup." },
          description: { type: "string", description: `What the action does (at most ${D365_LIMITS.description} characters).` },
          kind: { type: "string", enum: [...D365_ACTION_KINDS] },
          target: {
            type: "object",
            additionalProperties: false,
            required: ["by", "role", "value"],
            properties: {
              by: { type: "string", enum: [...D365_TARGET_KINDS] },
              role: { type: "string", description: "ARIA role when by is role, otherwise empty." },
              value: {
                type: "string",
                description: "Accessible name, label, exact visible text or placeholder; empty when by is none.",
              },
            },
          },
          text: {
            type: "string",
            description:
              "navigate: relative path starting with /; fill: value to type; select: option label; press: key; expectText: expected text; otherwise empty.",
          },
        },
      },
    },
    notes: {
      type: "string",
      description: `Assumptions and anything the reviewer must check (at most ${D365_LIMITS.notes} characters).`,
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], where: string): void {
  for (const key of keys) {
    if (!(key in value)) throw new D365ScriptError(`${where} is missing "${key}".`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new D365ScriptError(`${where} has unexpected field "${key}".`);
  }
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const CONTROL_CHARS_STRICT = /[\u0000-\u001f\u007f]/;

function readString(
  value: unknown,
  max: number,
  where: string,
  options: { required: boolean; multiline?: boolean },
): string {
  if (typeof value !== "string") throw new D365ScriptError(`${where} must be a string.`);
  const text = options.multiline ? value : value.trim();
  if (options.required && text.trim().length === 0) throw new D365ScriptError(`${where} must not be empty.`);
  if (text.length > max) throw new D365ScriptError(`${where} exceeds ${max} characters.`);
  if ((options.multiline ? CONTROL_CHARS : CONTROL_CHARS_STRICT).test(text)) {
    throw new D365ScriptError(`${where} contains control characters.`);
  }
  return text;
}

function readInteger(value: unknown, min: number, max: number, where: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new D365ScriptError(`${where} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

/** Checks a navigate path is relative to the configured app; absolute and protocol-relative URLs are refused. */
export function assertRelativePath(text: string, where: string): void {
  if (!text.startsWith("/") || text.startsWith("//") || text.includes("\\")) {
    throw new D365ScriptError(`${where} must be a relative path starting with a single "/".`);
  }
}

/** Resolves a navigate path against the base URL and refuses anything that leaves its origin. */
export function resolveNavigateUrl(relativePath: string, baseUrl: string): string {
  assertRelativePath(relativePath, "The navigation path");
  const base = new URL(baseUrl);
  const url = new URL(relativePath, base);
  if (url.origin !== base.origin) {
    throw new D365ScriptError("The navigation path leaves the configured Dynamics 365 address.");
  }
  return url.toString();
}

function readTarget(raw: unknown, kind: D365ActionKind, where: string): D365Target {
  if (!isRecord(raw)) throw new D365ScriptError(`${where} target must be an object.`);
  assertExactKeys(raw, ["by", "role", "value"], `${where} target`);
  if (typeof raw.by !== "string" || !(D365_TARGET_KINDS as readonly string[]).includes(raw.by)) {
    throw new D365ScriptError(`${where} target "by" must be one of ${D365_TARGET_KINDS.join(", ")}.`);
  }
  const by = raw.by as D365TargetKind;
  const role = readString(raw.role, 40, `${where} target role`, { required: false });
  const value = readString(raw.value, D365_LIMITS.targetValue, `${where} target value`, { required: false });

  if (KINDS_WITHOUT_TARGET.includes(kind)) {
    if (by !== "none" || role || value) throw new D365ScriptError(`${where} (${kind}) must not have a target.`);
    return { by, role: "", value: "" };
  }
  if (by === "none") throw new D365ScriptError(`${where} (${kind}) needs a target.`);
  if (!value) throw new D365ScriptError(`${where} target value must not be empty.`);
  if (by === "role") {
    if (!(D365_ROLES as readonly string[]).includes(role)) {
      throw new D365ScriptError(`${where} target role "${role}" is not supported.`);
    }
  } else if (role) {
    throw new D365ScriptError(`${where} target role is only allowed when "by" is role.`);
  }
  return { by, role, value };
}

function readAction(raw: unknown, index: number, maxStepIndex: number): D365Action {
  const where = `Action ${index + 1}`;
  if (!isRecord(raw)) throw new D365ScriptError(`${where} must be an object.`);
  assertExactKeys(raw, ["stepIndex", "description", "kind", "target", "text"], where);
  if (typeof raw.kind !== "string" || !(D365_ACTION_KINDS as readonly string[]).includes(raw.kind)) {
    throw new D365ScriptError(`${where} kind must be one of ${D365_ACTION_KINDS.join(", ")}.`);
  }
  const kind = raw.kind as D365ActionKind;
  const stepIndex = readInteger(raw.stepIndex, 0, maxStepIndex, `${where} stepIndex`);
  const description = readString(raw.description, D365_LIMITS.description, `${where} description`, { required: true });
  const target = readTarget(raw.target, kind, where);
  const text = readString(raw.text, D365_LIMITS.text, `${where} text`, {
    required: false,
    multiline: kind === "fill",
  });

  if (KINDS_WITHOUT_TEXT.includes(kind) && text) throw new D365ScriptError(`${where} (${kind}) must not have text.`);
  if (KINDS_REQUIRING_TEXT.includes(kind) && !text.trim()) {
    throw new D365ScriptError(`${where} (${kind}) needs text.`);
  }
  if (kind === "navigate") assertRelativePath(text, `${where} path`);
  if (kind === "press" && !(D365_PRESS_KEYS as readonly string[]).includes(text)) {
    throw new D365ScriptError(`${where} key must be one of ${D365_PRESS_KEYS.join(", ")}.`);
  }
  return { stepIndex, description, kind, target, text };
}

export function validateActions(raw: unknown, maxStepIndex: number = D365_LIMITS.stepIndex): D365Action[] {
  if (!Array.isArray(raw)) throw new D365ScriptError("actions must be an array.");
  if (raw.length === 0) throw new D365ScriptError("The script has no actions.");
  if (raw.length > D365_LIMITS.actionsPerScript) {
    throw new D365ScriptError(`The script has more than ${D365_LIMITS.actionsPerScript} actions.`);
  }
  return raw.map((action, index) => readAction(action, index, maxStepIndex));
}

/** Parses the model's structured reply for one case into a script awaiting review. */
export function parseGeneratedScript(content: string, testCase: D365CaseInput): D365Script {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw new D365ScriptError("The response was not valid JSON.");
  }
  if (!isRecord(data)) throw new D365ScriptError("The response must be a JSON object.");
  assertExactKeys(data, ["actions", "notes"], "The response");
  const maxStep = testCase.steps.reduce((max, step) => Math.max(max, step.index), 0);
  const actions = validateActions(data.actions, maxStep);
  const notes = readString(data.notes, D365_LIMITS.notes, "notes", { required: false, multiline: true }).trim();
  return { caseId: testCase.id, caseTitle: testCase.title, caseRevision: testCase.revision, actions, notes };
}

/** Validates a reviewed script submitted for execution. */
export function validateScript(raw: unknown, index: number): D365Script {
  const where = `Script ${index + 1}`;
  if (!isRecord(raw)) throw new D365ScriptError(`${where} must be an object.`);
  assertExactKeys(raw, ["caseId", "caseTitle", "caseRevision", "actions", "notes"], where);
  const caseId = readInteger(raw.caseId, 1, Number.MAX_SAFE_INTEGER, `${where} caseId`);
  const caseTitle = readString(raw.caseTitle, D365_LIMITS.caseTitle, `${where} caseTitle`, { required: true });
  const caseRevision = readInteger(raw.caseRevision, 0, Number.MAX_SAFE_INTEGER, `${where} caseRevision`);
  let actions: D365Action[];
  try {
    actions = validateActions(raw.actions);
  } catch (error) {
    if (error instanceof D365ScriptError) throw new D365ScriptError(`${where}: ${error.message}`);
    throw error;
  }
  const notes = readString(raw.notes, D365_LIMITS.notes, `${where} notes`, { required: false, multiline: true });
  return { caseId, caseTitle, caseRevision, actions, notes };
}

export function validateScripts(raw: unknown, maxScripts: number): D365Script[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new D365ScriptError("scripts must be a non-empty array.");
  if (raw.length > maxScripts) throw new D365ScriptError(`At most ${maxScripts} scripts can run at once.`);
  const scripts = raw.map((script, index) => validateScript(script, index));
  const ids = new Set(scripts.map((script) => script.caseId));
  if (ids.size !== scripts.length) throw new D365ScriptError("Each test case can appear only once in a run.");
  return scripts;
}

function readCaseInput(raw: unknown, index: number): D365CaseInput {
  const where = `Case ${index + 1}`;
  if (!isRecord(raw)) throw new D365ScriptError(`${where} must be an object.`);
  assertExactKeys(raw, ["id", "title", "revision", "steps", "warnings"], where);
  const id = readInteger(raw.id, 1, Number.MAX_SAFE_INTEGER, `${where} id`);
  const title = readString(raw.title, D365_LIMITS.caseTitle, `${where} title`, { required: true });
  const revision = readInteger(raw.revision, 0, Number.MAX_SAFE_INTEGER, `${where} revision`);
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    throw new D365ScriptError(`${where} must have at least one step.`);
  }
  if (raw.steps.length > D365_LIMITS.caseSteps) throw new D365ScriptError(`${where} has too many steps.`);
  const steps = raw.steps.map((step, stepIndex) => {
    const stepWhere = `${where} step ${stepIndex + 1}`;
    if (!isRecord(step)) throw new D365ScriptError(`${stepWhere} must be an object.`);
    assertExactKeys(step, ["index", "action", "expected"], stepWhere);
    return {
      index: readInteger(step.index, 1, D365_LIMITS.stepIndex, `${stepWhere} index`),
      action: readString(step.action, D365_LIMITS.caseStepText, `${stepWhere} action`, { required: false, multiline: true }),
      expected: readString(step.expected, D365_LIMITS.caseStepText, `${stepWhere} expected`, {
        required: false,
        multiline: true,
      }),
    };
  });
  if (!Array.isArray(raw.warnings) || raw.warnings.length > D365_LIMITS.caseWarnings) {
    throw new D365ScriptError(`${where} warnings must be an array of at most ${D365_LIMITS.caseWarnings}.`);
  }
  const warnings = raw.warnings.map((warning, warningIndex) =>
    readString(warning, D365_LIMITS.caseWarning, `${where} warning ${warningIndex + 1}`, { required: true }),
  );
  return { id, title, revision, steps, warnings };
}

export function validateCaseInputs(raw: unknown, maxCases: number): D365CaseInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new D365ScriptError("cases must be a non-empty array.");
  if (raw.length > maxCases) throw new D365ScriptError(`At most ${maxCases} test cases can be scripted at once.`);
  const cases = raw.map((testCase, index) => readCaseInput(testCase, index));
  if (new Set(cases.map((testCase) => testCase.id)).size !== cases.length) {
    throw new D365ScriptError("Each test case can appear only once.");
  }
  return cases;
}
