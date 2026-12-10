import path from "node:path";
import { readRequiredInteger } from "../ado/picker-config";
import { ConfigurationError } from "../ai/mcp-config";

export const D365_ENV = {
  baseUrl: "D365_BASE_URL",
  profileDir: "D365_BROWSER_PROFILE_DIR",
  resultsDir: "D365_RESULTS_DIR",
  signInTimeout: "D365_SIGN_IN_TIMEOUT_SECONDS",
  actionTimeout: "D365_ACTION_TIMEOUT_SECONDS",
  generationTimeout: "D365_GENERATION_TIMEOUT_SECONDS",
  maxCasesPerRun: "D365_MAX_CASES_PER_RUN",
} as const;

export interface D365Settings {
  /** Normalized https URL of the Dynamics 365 app, without fragment. */
  baseUrl: string;
  origin: string;
  profileDir: string;
  resultsDir: string;
  signInTimeoutMs: number;
  actionTimeoutMs: number;
  generationTimeoutMs: number;
  maxCasesPerRun: number;
}

type Env = Record<string, string | undefined>;

function readBaseUrl(env: Env): { baseUrl: string; origin: string } {
  const raw = env[D365_ENV.baseUrl]?.trim() ?? "";
  if (!raw) {
    throw new ConfigurationError(
      `${D365_ENV.baseUrl} is not configured. Set it in .env.local to the https address of your Dynamics 365 app.`,
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigurationError(`${D365_ENV.baseUrl} must be a valid https URL.`);
  }
  if (url.protocol !== "https:") throw new ConfigurationError(`${D365_ENV.baseUrl} must use https.`);
  if (url.username || url.password) {
    throw new ConfigurationError(`${D365_ENV.baseUrl} must not contain a user name or password.`);
  }
  if (url.hash) throw new ConfigurationError(`${D365_ENV.baseUrl} must not contain a fragment.`);
  return { baseUrl: url.toString(), origin: url.origin };
}

function readAbsoluteDir(env: Env, name: string, purpose: string): string {
  const raw = env[name]?.trim() ?? "";
  if (!raw) {
    throw new ConfigurationError(`${name} is not configured. Set it in .env.local to an absolute folder path for ${purpose}.`);
  }
  if (!path.isAbsolute(raw)) throw new ConfigurationError(`${name} must be an absolute folder path.`);
  return path.resolve(raw);
}

function isSameOrInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Reads the Dynamics 365 run settings. Every value is required; there are no
 * built-in defaults for the target, folders, timeouts or limits.
 */
export function readD365Settings(env: Env = process.env): D365Settings {
  const { baseUrl, origin } = readBaseUrl(env);
  const profileDir = readAbsoluteDir(env, D365_ENV.profileDir, "the dedicated Edge profile used for test runs");
  const resultsDir = readAbsoluteDir(env, D365_ENV.resultsDir, "test results and screenshots");
  if (isSameOrInside(resultsDir, profileDir) || isSameOrInside(profileDir, resultsDir)) {
    throw new ConfigurationError(`${D365_ENV.resultsDir} and ${D365_ENV.profileDir} must be separate folders.`);
  }
  const signInTimeoutSeconds = readRequiredInteger(env, D365_ENV.signInTimeout, { min: 10, max: 1800 }, "seconds");
  const actionTimeoutSeconds = readRequiredInteger(env, D365_ENV.actionTimeout, { min: 1, max: 300 }, "seconds");
  const generationTimeoutSeconds = readRequiredInteger(
    env,
    D365_ENV.generationTimeout,
    { min: 10, max: 600 },
    "seconds",
  );
  const maxCasesPerRun = readRequiredInteger(env, D365_ENV.maxCasesPerRun, { min: 1, max: 200 }, "test cases");
  return {
    baseUrl,
    origin,
    profileDir,
    resultsDir,
    signInTimeoutMs: signInTimeoutSeconds * 1000,
    actionTimeoutMs: actionTimeoutSeconds * 1000,
    generationTimeoutMs: generationTimeoutSeconds * 1000,
    maxCasesPerRun,
  };
}
