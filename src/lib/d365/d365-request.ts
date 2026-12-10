import type { D365CaseInput, D365Script } from "../../types/d365";
import { HttpError } from "../http/request-guards";
import { D365ScriptError, validateCaseInputs, validateScripts } from "./script-schema";

export const D365_GENERATE_BODY_LIMIT_BYTES = 262_144;
export const D365_RUN_BODY_LIMIT_BYTES = 524_288;

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function asRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

function assertKeys(record: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) throw new HttpError(400, `Unexpected field "${key}".`);
  }
}

function asBadRequest<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof D365ScriptError) throw new HttpError(400, error.message);
    throw error;
  }
}

export function parseGenerateRequest(body: unknown, maxCases: number): D365CaseInput[] {
  const record = asRecord(body);
  assertKeys(record, ["cases"]);
  return asBadRequest(() => validateCaseInputs(record.cases, maxCases));
}

export function parseRunRequest(body: unknown, maxScripts: number): D365Script[] {
  const record = asRecord(body);
  assertKeys(record, ["approved", "scripts"]);
  if (record.approved !== true) {
    throw new HttpError(400, "The scripts must be reviewed and approved before they can run.");
  }
  return asBadRequest(() => validateScripts(record.scripts, maxScripts));
}

/**
 * Runs drive a browser on the machine hosting the app, so they are only
 * accepted when the app is reached through a loopback address.
 */
export function assertLoopbackRequest(request: Request): void {
  const host = request.headers.get("host") ?? "";
  let hostname = "";
  try {
    hostname = new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    hostname = "";
  }
  if (!LOOPBACK_HOSTNAMES.has(hostname) || request.headers.has("x-forwarded-for") || request.headers.has("forwarded")) {
    throw new HttpError(403, "Test runs can only be started from this computer (http://localhost).");
  }
}
