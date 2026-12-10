import type { PickerCaseDetail, PickerCaseRef, PickerPlan, PickerProject, PickerSuite } from "../../types/picker";
import { PROJECT_PAGE_SIZE, pickerCalls, type AllowedCall } from "./picker-allowlist";
import { PickerError } from "./picker-errors";
import {
  parseCaseDetails,
  parseCasesPage,
  parsePlansPage,
  parseProjectsPage,
  parseSuitesPage,
  type Page,
} from "./picker-parsers";

/** Upper bound on pages fetched for one listing; exceeding it is reported, not truncated. */
export const MAX_PAGES = 50;

export interface PickerCaller {
  call(call: AllowedCall, signal?: AbortSignal): Promise<unknown>;
}

function tooManyPages(what: string): never {
  throw new PickerError("unexpected_response", `Azure DevOps returned more than ${MAX_PAGES} pages of ${what}.`);
}

function dedupe<T extends { id: number | string }>(items: T[]): T[] {
  const seen = new Set<number | string>();
  return items.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
}

async function collectByToken<T>(
  what: string,
  fetchPage: (token: string | undefined) => Promise<Page<T>>,
  stopAfter?: (collected: T[]) => boolean,
): Promise<T[]> {
  const items: T[] = [];
  const seenTokens = new Set<string>();
  let token: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page >= MAX_PAGES) tooManyPages(what);
    const result = await fetchPage(token);
    items.push(...result.items);
    if (!result.continuationToken || stopAfter?.(items)) return items;
    if (seenTokens.has(result.continuationToken)) {
      throw new PickerError("unexpected_response", `Azure DevOps repeated a continuation token for ${what}.`);
    }
    seenTokens.add(result.continuationToken);
    token = result.continuationToken;
  }
}

export async function listProjects(caller: PickerCaller, signal?: AbortSignal): Promise<PickerProject[]> {
  const items: PickerProject[] = [];
  for (let page = 0; ; page += 1) {
    if (page >= MAX_PAGES) tooManyPages("projects");
    const batch = parseProjectsPage(await caller.call(pickerCalls.listProjects(page * PROJECT_PAGE_SIZE), signal));
    items.push(...batch);
    if (batch.length < PROJECT_PAGE_SIZE) return dedupe(items);
  }
}

export async function listPlans(caller: PickerCaller, project: string, signal?: AbortSignal): Promise<PickerPlan[]> {
  return dedupe(
    await collectByToken("test plans", async (token) =>
      parsePlansPage(await caller.call(pickerCalls.listPlans(project, token), signal)),
    ),
  );
}

/**
 * The server builds the suite tree per page, so a suite whose parent arrived
 * on a different page is reported as a root (parentSuiteId null, depth 0).
 */
export async function listSuites(
  caller: PickerCaller,
  project: string,
  planId: number,
  signal?: AbortSignal,
): Promise<PickerSuite[]> {
  return dedupe(
    await collectByToken("test suites", async (token) =>
      parseSuitesPage(await caller.call(pickerCalls.listSuites(project, planId, token), signal)),
    ),
  );
}

export interface CaseListing {
  items: PickerCaseRef[];
  truncated: boolean;
  limit: number;
}

/** Stops fetching once more than `maxCases` cases are seen and reports the listing as truncated. */
export async function listCases(
  caller: PickerCaller,
  project: string,
  planId: number,
  suiteId: number,
  maxCases: number,
  signal?: AbortSignal,
): Promise<CaseListing> {
  const all = await collectByToken(
    "test cases",
    async (token) => parseCasesPage(await caller.call(pickerCalls.listCases(project, planId, suiteId, token), signal)),
    (collected) => dedupe(collected).length > maxCases,
  );
  const unique = dedupe(all);
  return { items: unique.slice(0, maxCases), truncated: unique.length > maxCases, limit: maxCases };
}

export async function getCaseDetails(
  caller: PickerCaller,
  project: string,
  ids: number[],
  signal?: AbortSignal,
): Promise<PickerCaseDetail[]> {
  return parseCaseDetails(await caller.call(pickerCalls.getSteps(project, ids), signal), ids);
}
