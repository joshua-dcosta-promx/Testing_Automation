import { randomUUID } from "node:crypto";
import type { FunctionalTestCase } from "../../types/chat-stream";

export const FUNCTIONAL_LIMITS = {
  answer: 8000,
  cases: 30,
  title: 300,
  preconditions: 1000,
  expectedResults: 1000,
  steps: 20,
  step: 1000,
  storyReference: 100,
} as const;

const FUNCTIONAL_PATTERNS = [
  /\bfunctional\s+tests?\b/i,
  /\b(?:generate|generating|draft|drafting|create|creating|design|designing)\b[\s\S]{0,80}?\btest\s*cases?\b/i,
];

/**
 * Requests to create cases that were already drafted and reviewed (for example
 * the UI's "create selected test cases" prompt) are ordinary chat turns that go
 * through write approval, not requests for a new draft.
 */
const CREATE_REVIEWED_CASES_PATTERN =
  /\b(?:create|creating|add|adding|save|saving)\b[\s\S]{0,60}?\b(?:selected|reviewed|drafted|approved)\s+test\s*cases?\b/i;

/** True when the prompt asks for functional tests or for test cases to be drafted. */
export function isFunctionalDraftRequest(message: string): boolean {
  if (CREATE_REVIEWED_CASES_PATTERN.test(message)) return false;
  return FUNCTIONAL_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Response schema for functional turns. Strict providers require every property
 * and reject `additionalProperties`; length limits are enforced by
 * {@link parseFunctionalDraft} because strict schemas cannot express them.
 */
export const FUNCTIONAL_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["answer", "testCases"],
  properties: {
    answer: {
      type: "string",
      description: `Short explanation for the user (at most ${FUNCTIONAL_LIMITS.answer} characters).`,
    },
    testCases: {
      type: "array",
      description: `Drafted test cases (at most ${FUNCTIONAL_LIMITS.cases}). Empty when no cases can be drafted.`,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "preconditions", "steps", "expectedResults", "priority", "storyReference"],
        properties: {
          title: { type: "string", description: `At most ${FUNCTIONAL_LIMITS.title} characters.` },
          preconditions: {
            type: "string",
            description: `At most ${FUNCTIONAL_LIMITS.preconditions} characters.`,
          },
          steps: {
            type: "array",
            description: `Ordered atomic steps (1 to ${FUNCTIONAL_LIMITS.steps}), each at most ${FUNCTIONAL_LIMITS.step} characters.`,
            items: { type: "string" },
          },
          expectedResults: {
            type: "string",
            description: `At most ${FUNCTIONAL_LIMITS.expectedResults} characters.`,
          },
          priority: { type: "integer", enum: [1, 2, 3, 4], description: "1 is highest, 4 is lowest." },
          storyReference: {
            type: "string",
            description: `Source user story ID or reference (at most ${FUNCTIONAL_LIMITS.storyReference} characters).`,
          },
        },
      },
    },
  },
};

export class FunctionalDraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FunctionalDraftError";
  }
}

export interface FunctionalDraft {
  answer: string;
  storyIds: string[];
  cases: FunctionalTestCase[];
}

const CASE_KEYS = ["title", "preconditions", "steps", "expectedResults", "priority", "storyReference"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], where: string): void {
  for (const key of keys) {
    if (!(key in value)) throw new FunctionalDraftError(`${where} is missing "${key}".`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new FunctionalDraftError(`${where} has unexpected field "${key}".`);
  }
}

function readString(
  value: unknown,
  max: number,
  where: string,
  { required }: { required: boolean },
): string {
  if (typeof value !== "string") throw new FunctionalDraftError(`${where} must be a string.`);
  const trimmed = value.trim();
  if (required && trimmed.length === 0) throw new FunctionalDraftError(`${where} must not be empty.`);
  if (trimmed.length > max) throw new FunctionalDraftError(`${where} exceeds ${max} characters.`);
  return trimmed;
}

function readCase(raw: unknown, index: number, newId: () => string): FunctionalTestCase {
  const where = `Test case ${index + 1}`;
  if (!isRecord(raw)) throw new FunctionalDraftError(`${where} must be an object.`);
  assertExactKeys(raw, CASE_KEYS, where);

  const title = readString(raw.title, FUNCTIONAL_LIMITS.title, `${where} title`, { required: true });
  const preconditions = readString(raw.preconditions, FUNCTIONAL_LIMITS.preconditions, `${where} preconditions`, {
    required: false,
  });
  const expected = readString(raw.expectedResults, FUNCTIONAL_LIMITS.expectedResults, `${where} expected result`, {
    required: true,
  });
  const storyReference = readString(raw.storyReference, FUNCTIONAL_LIMITS.storyReference, `${where} story reference`, {
    required: false,
  });

  if (!Array.isArray(raw.steps)) throw new FunctionalDraftError(`${where} steps must be an array.`);
  if (raw.steps.length === 0) throw new FunctionalDraftError(`${where} must have at least one step.`);
  if (raw.steps.length > FUNCTIONAL_LIMITS.steps) {
    throw new FunctionalDraftError(`${where} has more than ${FUNCTIONAL_LIMITS.steps} steps.`);
  }
  const steps = raw.steps.map((step, stepIndex) =>
    readString(step, FUNCTIONAL_LIMITS.step, `${where} step ${stepIndex + 1}`, { required: true }),
  );

  const priority = raw.priority;
  if (typeof priority !== "number" || !Number.isInteger(priority) || priority < 1 || priority > 4) {
    throw new FunctionalDraftError(`${where} priority must be an integer from 1 to 4.`);
  }

  return {
    id: newId(),
    title,
    steps,
    expected,
    ...(preconditions ? { preconditions } : {}),
    priority: priority as FunctionalTestCase["priority"],
    storyReference,
    status: "pending",
  };
}

/**
 * Parses and validates the model's structured functional response.
 * Throws {@link FunctionalDraftError} on any malformed or out-of-bounds value.
 */
export function parseFunctionalDraft(content: string, newId: () => string = randomUUID): FunctionalDraft {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw new FunctionalDraftError("The response was not valid JSON.");
  }
  if (!isRecord(data)) throw new FunctionalDraftError("The response must be a JSON object.");
  assertExactKeys(data, ["answer", "testCases"], "The response");

  const answer = readString(data.answer, FUNCTIONAL_LIMITS.answer, "The answer", { required: true });
  if (!Array.isArray(data.testCases)) throw new FunctionalDraftError("testCases must be an array.");
  if (data.testCases.length > FUNCTIONAL_LIMITS.cases) {
    throw new FunctionalDraftError(`The response has more than ${FUNCTIONAL_LIMITS.cases} test cases.`);
  }

  const cases = data.testCases.map((raw, index) => readCase(raw, index, newId));
  const storyIds = [...new Set(cases.map((testCase) => testCase.storyReference).filter(Boolean))];
  return { answer, storyIds, cases };
}
