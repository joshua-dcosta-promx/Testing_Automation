import { ConfigurationError, readAdoMcpSettings } from "../ai/mcp-config";

export const PICKER_TIMEOUT_ENV = "ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS";
export const PICKER_MAX_CASES_ENV = "ADO_PICKER_MAX_CASES_PER_SUITE";

const TIMEOUT_RANGE = { min: 10, max: 1800 } as const;
const MAX_CASES_RANGE = { min: 1, max: 10000 } as const;

export interface PickerSettings {
  organization: string;
  /** Applies to each picker request, including any interactive sign-in it triggers. */
  timeoutMs: number;
  maxCasesPerSuite: number;
}

type Env = Record<string, string | undefined>;

export function readRequiredInteger(env: Env, name: string, range: { min: number; max: number }, unit: string): number {
  const raw = env[name]?.trim() ?? "";
  if (!raw) {
    throw new ConfigurationError(
      `${name} is not configured. Set it in .env.local to a whole number of ${unit} between ${range.min} and ${range.max}.`,
    );
  }
  if (!/^\d+$/.test(raw)) {
    throw new ConfigurationError(`${name} must be a whole number of ${unit}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < range.min || value > range.max) {
    throw new ConfigurationError(`${name} must be between ${range.min} and ${range.max} ${unit}.`);
  }
  return value;
}

/**
 * Reads the picker settings. There are deliberately no defaults for the timeout
 * or the case limit: the picker refuses to run until both are configured.
 */
export function readPickerSettings(env: Env = process.env): PickerSettings {
  const { organization } = readAdoMcpSettings(env);
  const timeoutSeconds = readRequiredInteger(env, PICKER_TIMEOUT_ENV, TIMEOUT_RANGE, "seconds");
  const maxCasesPerSuite = readRequiredInteger(env, PICKER_MAX_CASES_ENV, MAX_CASES_RANGE, "test cases");
  return { organization, timeoutMs: timeoutSeconds * 1000, maxCasesPerSuite };
}
