import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  D365Action,
  D365ActionResult,
  D365CaseResult,
  D365RunEvent,
  D365RunSummary,
  D365Script,
} from "../../types/d365";
import type { D365Settings } from "./d365-config";
import { resolveNavigateUrl, validateScript } from "./script-schema";

/** Browser operations the runner needs; the real one drives Microsoft Edge. */
export interface D365Driver {
  start(): Promise<void>;
  /** Opens the app and waits until the browser is back on the app's origin after any sign-in. */
  signIn(baseUrl: string, origin: string, timeoutMs: number): Promise<void>;
  /** Performs one action. For navigate, `url` is the already-checked absolute address. */
  perform(action: D365Action, url: string | null, timeoutMs: number): Promise<void>;
  screenshot(filePath: string): Promise<void>;
  /** Closes the browser; safe to call more than once. */
  stop(): Promise<void>;
}

export interface RunOptions {
  settings: D365Settings;
  scripts: readonly D365Script[];
  driver: D365Driver;
  emit: (event: D365RunEvent) => void;
  signal: AbortSignal;
  /** Parent folder for the temporary script files; defaults to the OS temp folder. */
  scriptsRoot?: string;
  now?: () => Date;
}

export const SCRIPTS_FOLDER_NAME = "devops-testing-assistant-scripts";

const MAX_ERROR_LENGTH = 500;

export function summarizeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  // Strip ANSI colour codes that browser automation errors can contain.
  const text = (firstLine ?? "Unknown error").replace(/\u001b\[[0-9;]*m/g, "");
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text;
}

function createRunId(now: Date): string {
  return `${now.toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
}

function notRunActions(script: D365Script): D365ActionResult[] {
  return script.actions.map((action, index) => ({
    index,
    stepIndex: action.stepIndex,
    kind: action.kind,
    description: action.description,
    outcome: "notRun",
    durationMs: 0,
  }));
}

/**
 * Runs reviewed scripts in one browser session. Scripts are written to a
 * private temporary folder, executed from those files and always deleted
 * afterwards; results and failure screenshots stay in the results folder.
 */
export async function runScripts(options: RunOptions): Promise<D365RunSummary> {
  const { settings, scripts, driver, emit, signal } = options;
  const now = options.now ?? (() => new Date());
  const runId = createRunId(now());
  const scriptsDir = path.join(options.scriptsRoot ?? os.tmpdir(), SCRIPTS_FOLDER_NAME, runId);
  const runResultsDir = path.join(settings.resultsDir, runId);

  const results: D365CaseResult[] = scripts.map((script) => ({
    caseId: script.caseId,
    caseTitle: script.caseTitle,
    caseRevision: script.caseRevision,
    outcome: "notRun",
    actions: notRunActions(script),
  }));

  const onAbort = () => void driver.stop().catch(() => undefined);
  signal.addEventListener("abort", onAbort, { once: true });

  let runError: string | undefined;
  const startedAt = now();
  try {
    await mkdir(runResultsDir, { recursive: true });
    await mkdir(scriptsDir, { recursive: true, mode: 0o700 });
    const files: string[] = [];
    for (const script of scripts) {
      const file = path.join(scriptsDir, `case-${script.caseId}.json`);
      await writeFile(file, JSON.stringify(script, null, 2), { encoding: "utf8", mode: 0o600 });
      files.push(file);
    }

    emit({ type: "status", status: "Opening Microsoft Edge…" });
    await driver.start();
    if (signal.aborted) throw new Error("cancelled");
    emit({ type: "status", status: "Waiting for Dynamics 365 sign-in in the Edge window…" });
    await driver.signIn(settings.baseUrl, settings.origin, settings.signInTimeoutMs);

    for (let caseIndex = 0; caseIndex < scripts.length; caseIndex++) {
      if (signal.aborted) break;
      // Execute exactly what was written for this run, re-validated after reading it back.
      const script = validateScript(JSON.parse(await readFile(files[caseIndex], "utf8")), caseIndex);
      const result = results[caseIndex];
      emit({ type: "case_start", caseId: script.caseId });
      emit({ type: "status", status: `Running test case #${script.caseId}…` });

      for (let index = 0; index < script.actions.length; index++) {
        if (signal.aborted) break;
        const action = script.actions[index];
        const actionResult = result.actions[index];
        const began = Date.now();
        try {
          const url = action.kind === "navigate" ? resolveNavigateUrl(action.text, settings.baseUrl) : null;
          await driver.perform(action, url, settings.actionTimeoutMs);
          actionResult.outcome = "passed";
        } catch (error) {
          actionResult.outcome = "failed";
          actionResult.error = signal.aborted ? "The run was cancelled." : summarizeError(error);
        }
        actionResult.durationMs = Date.now() - began;
        emit({ type: "action", caseId: script.caseId, result: { ...actionResult } });
        if (actionResult.outcome === "failed") break;
      }

      const failed = result.actions.find((action) => action.outcome === "failed");
      if (failed) {
        result.outcome = "failed";
        result.error = `Action ${failed.index + 1} (step ${failed.stepIndex}): ${failed.error}`;
        if (!signal.aborted) {
          const screenshot = `case-${script.caseId}-failure.png`;
          try {
            await driver.screenshot(path.join(runResultsDir, screenshot));
            result.screenshot = screenshot;
          } catch {
            // The page may be gone; the failure is still recorded.
          }
        }
      } else if (result.actions.every((action) => action.outcome === "passed")) {
        result.outcome = "passed";
      }
      emit({ type: "case_end", result: { ...result, actions: result.actions.map((action) => ({ ...action })) } });
    }
  } catch (error) {
    if (!signal.aborted) {
      runError = summarizeError(error);
      emit({ type: "error", message: `The run stopped: ${runError}` });
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    await driver.stop().catch(() => undefined);
    await rm(scriptsDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const scriptsDeleted = !existsSync(scriptsDir);
  const summary: D365RunSummary = {
    runId,
    resultsDir: runResultsDir,
    passed: results.filter((result) => result.outcome === "passed").length,
    failed: results.filter((result) => result.outcome === "failed").length,
    notRun: results.filter((result) => result.outcome === "notRun").length,
    scriptsDeleted,
    cancelled: signal.aborted,
  };

  try {
    await mkdir(runResultsDir, { recursive: true });
    await writeFile(
      path.join(runResultsDir, "results.json"),
      JSON.stringify(
        {
          runId,
          startedAt: startedAt.toISOString(),
          finishedAt: now().toISOString(),
          target: settings.origin,
          ...(runError ? { error: runError } : {}),
          summary,
          cases: results,
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch (error) {
    emit({ type: "error", message: `Results could not be saved: ${summarizeError(error)}` });
  }

  if (!scriptsDeleted) {
    emit({ type: "error", message: `The temporary scripts could not be deleted from ${scriptsDir}. Delete them manually.` });
  }
  emit({ type: "summary", summary });
  return summary;
}
