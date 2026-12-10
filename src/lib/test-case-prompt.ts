import type { TestCase } from "../types/chat";

/** Matches the server's chat message limit. */
export const MESSAGE_MAX_LENGTH = 6000;

/**
 * Builds the user prompt that asks the assistant to create reviewed draft cases.
 * The wording is recognized by the server as a creation request, not a new draft,
 * and every resulting write still needs explicit approval.
 */
export function buildCreateSelectedCasesPrompt(cases: readonly TestCase[]): string {
  const count = cases.length;
  const header =
    `Create the following ${count} selected test ${count === 1 ? "case" : "cases"} in Azure DevOps. ` +
    "Before creating anything, ask me which Test Plan and Test Suite to use, explain the proposed changes and wait for my approval. " +
    "Link each case to its story reference when one is given.";

  const blocks = cases.map((testCase, index) => {
    const lines = [`${index + 1}. Title: ${testCase.title}`];
    if (testCase.storyReference) lines.push(`   Story: ${testCase.storyReference}`);
    lines.push(`   Priority: ${testCase.priority}`);
    if (testCase.preconditions) lines.push(`   Preconditions: ${testCase.preconditions}`);
    lines.push("   Steps:");
    testCase.steps.forEach((step, stepIndex) => lines.push(`     ${stepIndex + 1}. ${step}`));
    lines.push(`   Expected result: ${testCase.expected}`);
    return lines.join("\n");
  });

  return [header, ...blocks].join("\n\n");
}
