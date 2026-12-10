const ALLOWED_DETAIL_KEYS: Record<string, string> = {
  project: "Project",
  team: "Team",
  repositoryId: "Repository",
  repository: "Repository",
  branch: "Branch",
  planId: "Test plan",
  suiteId: "Test suite",
  testCaseId: "Test case",
  workItemId: "Work item",
  id: "ID",
  workItemType: "Work item type",
  title: "Title",
  pipelineId: "Pipeline",
  definitionId: "Pipeline definition",
  buildId: "Build",
  runId: "Run",
};

export const MAX_PERMISSION_DETAILS = 6;
const MAX_DETAIL_VALUE_LENGTH = 120;

/**
 * Builds up to six short, human-readable target details from tool arguments.
 * Only allowlisted keys with primitive values are shown so credentials or
 * large payloads in arguments are never echoed to the browser.
 */
export function summarizePermissionArgs(args: unknown): string[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return [];
  }
  const details: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (details.length >= MAX_PERMISSION_DETAILS) break;
    const label = Object.prototype.hasOwnProperty.call(ALLOWED_DETAIL_KEYS, key)
      ? ALLOWED_DETAIL_KEYS[key]
      : undefined;
    if (!label) continue;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      continue;
    }
    const text = String(value).replace(/\s+/g, " ").trim();
    if (!text) continue;
    const clipped =
      text.length > MAX_DETAIL_VALUE_LENGTH ? `${text.slice(0, MAX_DETAIL_VALUE_LENGTH - 1)}…` : text;
    details.push(`${label}: ${clipped}`);
  }
  return details;
}
