import type { D365CaseInput, D365GenerateResponse, D365Script } from "../../types/d365";
import { D365_GENERATION_SCHEMA, D365_PRESS_KEYS, D365_ROLES, D365ScriptError, parseGeneratedScript } from "./script-schema";

/** A tool-less model session used only to turn test case steps into scripts. */
export interface GenerationSession {
  /** Sends one prompt with a response schema and returns the final reply text, if any. */
  ask(prompt: string, schema: Record<string, unknown>, timeoutMs: number): Promise<string | undefined>;
  close(): Promise<void>;
}

export const SCRIPT_GENERATION_INSTRUCTIONS = `
You convert manual Microsoft Dynamics 365 (model-driven app) test cases into browser action scripts.
A person reviews and edits every script before it runs in a real browser, so be precise and honest.

Rules:
- Reply only with the requested JSON structure. Do not write code.
- Allowed action kinds: navigate, click, fill, select, press, expectVisible, expectText.
- navigate: target.by "none"; text is a path relative to the app address that starts with "/". Use it only when a step names a specific page or URL path; the run already starts on the app's home page.
- press: target.by "none"; text is one of: ${D365_PRESS_KEYS.join(", ")}.
- Every other action needs a target. Prefer by "role" with the control's accessible name (roles: ${D365_ROLES.join(", ")}). Use "label" for form fields by their field label, "text" for exact visible text and "placeholder" for placeholder text.
- Use exact names and values from the test case. Never invent record names, credentials, field values or expected results that the steps do not state.
- Turn each expected result into expectVisible or expectText actions that check it.
- Set stepIndex to the test case step each action implements (0 only for setup actions).
- Do not include sign-in steps; the user signs in before the run.
- If a step is ambiguous, uses shared steps or parameters that were not expanded, or cannot be automated, add your best actions and explain what the reviewer must check in notes. If nothing can be automated, return one expectVisible action for the app's main navigation and explain in notes.
`.trim();

export function buildCasePrompt(testCase: D365CaseInput): string {
  const lines = [
    `Test case #${testCase.id}: ${testCase.title}`,
    "",
    "Steps:",
    ...testCase.steps.map(
      (step) =>
        `${step.index}. Action: ${step.action || "(none)"}\n   Expected: ${step.expected || "(none)"}`,
    ),
  ];
  if (testCase.warnings.length > 0) {
    lines.push("", "Notes from Azure DevOps:", ...testCase.warnings.map((warning) => `- ${warning}`));
  }
  lines.push("", "Write the browser action script for this test case.");
  return lines.join("\n");
}

export class GenerationAbortedError extends Error {
  constructor() {
    super("Script generation was cancelled.");
    this.name = "GenerationAbortedError";
  }
}

function describeFailure(error: unknown): string {
  if (error instanceof D365ScriptError) return `The generated script was invalid: ${error.message}`;
  if (error instanceof Error && /timeout|timed out/i.test(error.message)) {
    return "Script generation timed out.";
  }
  return "Script generation failed.";
}

/**
 * Generates one script per case, one at a time. A case that fails is reported
 * as a failure; no placeholder script is substituted for it.
 */
export async function generateScripts(
  cases: readonly D365CaseInput[],
  openSession: () => Promise<GenerationSession>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<D365GenerateResponse> {
  if (signal.aborted) throw new GenerationAbortedError();
  const session = await openSession();
  const scripts: D365Script[] = [];
  const failures: { caseId: number; error: string }[] = [];
  try {
    for (const testCase of cases) {
      if (signal.aborted) throw new GenerationAbortedError();
      try {
        const reply = await session.ask(buildCasePrompt(testCase), D365_GENERATION_SCHEMA, timeoutMs);
        if (!reply) throw new D365ScriptError("The assistant returned no script.");
        scripts.push(parseGeneratedScript(reply, testCase));
      } catch (error) {
        if (signal.aborted) throw new GenerationAbortedError();
        if (!(error instanceof D365ScriptError)) {
          console.error("[d365] script generation failed", error instanceof Error ? error.message : "unknown");
        }
        failures.push({ caseId: testCase.id, error: describeFailure(error) });
      }
    }
  } finally {
    await session.close().catch(() => undefined);
  }
  return { ok: true, scripts, failures };
}
