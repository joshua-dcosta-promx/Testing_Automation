import type {
  PickerCaseDetail,
  PickerCaseRef,
  PickerPlan,
  PickerProject,
  PickerStep,
  PickerSuite,
} from "../../types/picker";
import { PickerError } from "./picker-errors";

export const NAME_MAX_LENGTH = 300;
export const DESCRIPTION_MAX_LENGTH = 1000;
export const STEP_TEXT_MAX_LENGTH = 1000;
export const MAX_STEPS_PER_CASE = 100;
export const MAX_ITEMS_PER_PAGE = 1000;
const STEPS_XML_MAX_LENGTH = 1_000_000;
const MAX_SUITE_DEPTH = 50;

export const SHARED_STEPS_WARNING = "Contains shared steps that are not expanded.";
export const PARAMETERS_WARNING = "Uses parameters (@name) that are not expanded.";
export const NO_STEPS_WARNING = "Has no steps.";

type Json = Record<string, unknown>;

function unexpected(what: string): never {
  throw new PickerError("unexpected_response", `Azure DevOps returned an unexpected ${what}.`);
}

function isObject(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function name(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > NAME_MAX_LENGTH) unexpected(what);
  return value;
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value) || value.length > MAX_ITEMS_PER_PAGE) unexpected(what);
  return value;
}

function continuationToken(record: Json, what: string): string | undefined {
  const token = record.continuationToken;
  if (token === undefined || token === null) return undefined;
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) unexpected(what);
  return token;
}

export interface Page<T> {
  items: T[];
  continuationToken?: string;
}

export function parseProjectsPage(value: unknown): PickerProject[] {
  return list(value, "project list").map((item) => {
    if (!isObject(item) || typeof item.id !== "string" || item.id.length === 0) unexpected("project list");
    const description = typeof item.description === "string" ? item.description : "";
    return {
      id: item.id,
      name: name(item.name, "project name"),
      description: description.length > DESCRIPTION_MAX_LENGTH ? `${description.slice(0, DESCRIPTION_MAX_LENGTH - 1)}…` : description,
    };
  });
}

export function parsePlansPage(value: unknown): Page<PickerPlan> {
  if (!isObject(value)) unexpected("test plan list");
  const items = list(value.testPlans, "test plan list").map((item) => {
    if (!isObject(item) || !isId(item.id)) unexpected("test plan list");
    return { id: item.id, name: name(item.name, "test plan name"), state: typeof item.state === "string" ? item.state : "" };
  });
  return { items, continuationToken: continuationToken(value, "test plan list") };
}

/** Flattens the per-page suite tree the server builds, keeping parent links and depth. */
export function parseSuitesPage(value: unknown): Page<PickerSuite> {
  if (!isObject(value)) unexpected("test suite list");
  const items: PickerSuite[] = [];
  const visit = (node: unknown, parentSuiteId: number | null, depth: number) => {
    if (depth > MAX_SUITE_DEPTH || items.length >= MAX_ITEMS_PER_PAGE) unexpected("test suite list");
    if (!isObject(node) || !isId(node.id)) unexpected("test suite list");
    items.push({ id: node.id, name: name(node.name, "test suite name"), parentSuiteId, depth });
    if (node.children !== undefined) {
      for (const child of list(node.children, "test suite list")) visit(child, node.id, depth + 1);
    }
  };
  for (const root of list(value.testSuites, "test suite list")) visit(root, null, 0);
  return { items, continuationToken: continuationToken(value, "test suite list") };
}

export function parseCasesPage(value: unknown): Page<PickerCaseRef> {
  if (!isObject(value)) unexpected("test case list");
  const items = list(value.testCases, "test case list").map((item) => {
    if (!isObject(item) || !isObject(item.workItem) || !isId(item.workItem.id)) unexpected("test case list");
    return { id: item.workItem.id, name: name(item.workItem.name, "test case name") };
  });
  return { items, continuationToken: continuationToken(value, "test case list") };
}

// ---------------------------------------------------------------------------
// Steps XML (Microsoft.VSTS.TCM.Steps)
// ---------------------------------------------------------------------------

export class StepsFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepsFormatError";
  }
}

const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const HTML_ENTITIES: Record<string, string> = { ...XML_ENTITIES, nbsp: " " };

function decodeEntities(text: string, named: Record<string, string>): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return named[body.toLowerCase()] ?? match;
  });
}

/** Converts the HTML stored in a formatted step string into plain text lines. */
export function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(withBreaks, HTML_ENTITIES)
    .split("\n")
    .map((line) => line.replace(/[\s\u00a0]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: Record<string, string>;
}

function parseTag(raw: string): Tag | null {
  if (raw.startsWith("<?") || raw.startsWith("<!--")) return null;
  const match = /^<(\/?)([A-Za-z][\w.-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>$/.exec(raw);
  if (!match) throw new StepsFormatError("Steps contain a malformed tag.");
  const attributes: Record<string, string> = {};
  const attributePattern = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let attr = attributePattern.exec(match[3]); attr; attr = attributePattern.exec(match[3])) {
    attributes[attr[1].toLowerCase()] = decodeEntities(attr[2] ?? attr[3] ?? "", XML_ENTITIES);
  }
  return { name: match[2].toLowerCase(), closing: match[1] === "/", selfClosing: match[4] === "/", attributes };
}

const KNOWN_ELEMENTS = new Set(["steps", "step", "compref", "parameterizedstring", "description"]);

export interface ParsedSteps {
  steps: PickerStep[];
  sharedSteps: boolean;
  parameters: boolean;
}

/**
 * Parses the test case steps XML. Shared step references become marker
 * entries; their content and parameter values are not expanded. Anything
 * outside the known structure is rejected rather than partially returned.
 */
export function parseStepsXml(xml: string): ParsedSteps {
  if (xml.length > STEPS_XML_MAX_LENGTH) throw new StepsFormatError("Steps are too large.");
  const steps: PickerStep[] = [];
  const stack: string[] = [];
  let sharedSteps = false;
  let parameters = false;
  let current: { strings: string[]; formatted: boolean[] } | null = null;
  let stringBuffer: string | null = null;
  let stringFormatted = false;

  const pushStep = (step: Omit<PickerStep, "index">) => {
    if (steps.length >= MAX_STEPS_PER_CASE) {
      throw new StepsFormatError(`More than ${MAX_STEPS_PER_CASE} steps.`);
    }
    for (const text of [step.action, step.expected]) {
      if (text.length > STEP_TEXT_MAX_LENGTH) {
        throw new StepsFormatError(`A step is longer than ${STEP_TEXT_MAX_LENGTH} characters.`);
      }
      if (/(^|[^\w@])@[A-Za-z_][\w-]*/.test(text)) parameters = true;
    }
    steps.push({ index: steps.length + 1, ...step });
  };

  const tokens = xml.match(/<[^>]*>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (token[0] !== "<") {
      if (stringBuffer !== null) {
        stringBuffer += token;
      } else if (token.trim().length > 0 && stack[stack.length - 1] !== "description") {
        throw new StepsFormatError("Steps contain unexpected text.");
      }
      continue;
    }
    const tag = parseTag(token);
    if (!tag) continue;
    if (!KNOWN_ELEMENTS.has(tag.name)) throw new StepsFormatError(`Unsupported element <${tag.name}> in steps.`);
    if (stringBuffer !== null && !(tag.closing && tag.name === "parameterizedstring")) {
      throw new StepsFormatError("Unexpected element inside a step string.");
    }

    if (tag.closing) {
      if (stack.pop() !== tag.name) throw new StepsFormatError("Steps have mismatched tags.");
      if (tag.name === "parameterizedstring" && current && stringBuffer !== null) {
        current.strings.push(stringBuffer);
        current.formatted.push(stringFormatted);
        stringBuffer = null;
      } else if (tag.name === "step" && current) {
        const text = (index: number) => {
          const raw = decodeEntities(current!.strings[index] ?? "", XML_ENTITIES);
          return current!.formatted[index] ? htmlToText(raw) : raw.trim();
        };
        pushStep({ kind: "step", action: text(0), expected: text(1) });
        current = null;
      }
      continue;
    }

    const parent = stack[stack.length - 1];
    if (tag.name === "steps") {
      if (stack.length > 0) throw new StepsFormatError("Nested <steps> element.");
    } else if (tag.name === "step") {
      if (parent !== "steps" && parent !== "compref") throw new StepsFormatError("Misplaced <step> element.");
      const type = tag.attributes.type;
      if (type !== "ActionStep" && type !== "ValidateStep") throw new StepsFormatError("Unknown step type.");
      current = { strings: [], formatted: [] };
      if (tag.selfClosing) {
        pushStep({ kind: "step", action: "", expected: "" });
        current = null;
      }
    } else if (tag.name === "compref") {
      if (parent !== "steps" && parent !== "compref") throw new StepsFormatError("Misplaced <compref> element.");
      const ref = Number(tag.attributes.ref);
      if (!isId(ref)) throw new StepsFormatError("Shared steps reference is invalid.");
      sharedSteps = true;
      pushStep({
        kind: "sharedSteps",
        action: `Shared steps #${ref} (not expanded)`,
        expected: "",
        sharedStepsId: ref,
      });
    } else if (tag.name === "parameterizedstring") {
      if (parent !== "step" || !current) throw new StepsFormatError("Misplaced step string.");
      if (current.strings.length >= 2) throw new StepsFormatError("A step has more than two strings.");
      if (tag.selfClosing) {
        current.strings.push("");
        current.formatted.push(false);
      } else {
        stringBuffer = "";
        stringFormatted = tag.attributes.isformatted === "true";
      }
    } else if (tag.name === "description") {
      if (parent !== "step") throw new StepsFormatError("Misplaced <description> element.");
    }
    if (!tag.selfClosing) stack.push(tag.name);
  }
  if (stack.length > 0 || stringBuffer !== null) throw new StepsFormatError("Steps are incomplete.");
  if (tokens.length > 0 && !tokens.some((token) => /^<steps\b/i.test(token))) {
    throw new StepsFormatError("Steps have no <steps> root.");
  }
  return { steps, sharedSteps, parameters };
}

// ---------------------------------------------------------------------------
// Work items (wit_work_item get_batch)
// ---------------------------------------------------------------------------

/**
 * Converts the batch response into case details in the requested order.
 * A case whose steps cannot be read gets `error` set and no steps, so it can
 * be shown but not used.
 */
export function parseCaseDetails(value: unknown, requestedIds: readonly number[]): PickerCaseDetail[] {
  const rows = list(value, "work item batch");
  const byId = new Map<number, PickerCaseDetail>();
  for (const row of rows) {
    if (!isObject(row) || !isId(row.id) || !isObject(row.fields)) unexpected("work item batch");
    const fields = row.fields;
    if (fields["System.WorkItemType"] !== "Test Case") {
      throw new PickerError("invalid_request", `Work item ${row.id} is not a test case.`);
    }
    const revision = typeof fields["System.Rev"] === "number" ? fields["System.Rev"] : row.rev;
    if (!isId(revision)) unexpected("work item revision");
    const priority = fields["Microsoft.VSTS.Common.Priority"];
    const detail: PickerCaseDetail = {
      id: row.id,
      title: name(fields["System.Title"], "test case title"),
      revision,
      priority: typeof priority === "number" && Number.isInteger(priority) ? priority : null,
      steps: [],
      warnings: [],
      error: null,
    };
    const stepsXml = fields["Microsoft.VSTS.TCM.Steps"];
    if (stepsXml === undefined || stepsXml === null || (typeof stepsXml === "string" && stepsXml.trim() === "")) {
      detail.warnings.push(NO_STEPS_WARNING);
    } else if (typeof stepsXml !== "string") {
      detail.error = "Steps are not in the expected format.";
    } else {
      try {
        const parsed = parseStepsXml(stepsXml);
        detail.steps = parsed.steps;
        if (parsed.steps.length === 0) detail.warnings.push(NO_STEPS_WARNING);
        if (parsed.sharedSteps) detail.warnings.push(SHARED_STEPS_WARNING);
        if (parsed.parameters) detail.warnings.push(PARAMETERS_WARNING);
      } catch (error) {
        detail.error = error instanceof StepsFormatError ? `Steps could not be read: ${error.message}` : "Steps could not be read.";
      }
    }
    byId.set(row.id, detail);
  }
  if (byId.size !== requestedIds.length) unexpected("number of work items");
  return requestedIds.map((id) => byId.get(id) ?? unexpected("set of work items"));
}
