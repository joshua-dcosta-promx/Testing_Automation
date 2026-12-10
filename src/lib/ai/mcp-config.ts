import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MCPStdioServerConfig } from "@github/copilot-sdk";

export const ADO_MCP_SERVER_NAME = "azure-devops";
// Pinned in package.json/package-lock.json; launched from node_modules, never downloaded at runtime.
export const ADO_MCP_PACKAGE = "@azure-devops/mcp";
const ADO_MCP_ENTRY = ["node_modules", "@azure-devops", "mcp", "dist", "index.js"];
export const ADO_MCP_DOMAINS = [
  "core",
  "work-items",
  "repositories",
  "pipelines",
  "test-plans",
] as const;

export const ADO_AUTHENTICATION_MODES = ["interactive", "azcli"] as const;
export type AdoAuthenticationMode = (typeof ADO_AUTHENTICATION_MODES)[number];

export interface AdoMcpSettings {
  organization: string;
  authentication: AdoAuthenticationMode;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

const ORGANIZATION_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,48}[A-Za-z0-9])?$/;
const PLACEHOLDER_ORGANIZATIONS = new Set(["your-organization"]);

type Env = Record<string, string | undefined>;

export function readAdoMcpSettings(env: Env = process.env): AdoMcpSettings {
  const organization = env.ADO_ORGANIZATION?.trim() ?? "";
  if (!organization || PLACEHOLDER_ORGANIZATIONS.has(organization.toLowerCase())) {
    throw new ConfigurationError(
      "ADO_ORGANIZATION is not configured. Set it in .env.local to your Azure DevOps organization name.",
    );
  }
  if (!ORGANIZATION_PATTERN.test(organization)) {
    throw new ConfigurationError(
      "ADO_ORGANIZATION may contain only letters, digits and hyphens.",
    );
  }

  const rawMode = env.ADO_MCP_AUTHENTICATION?.trim().toLowerCase() || "interactive";
  if (!(ADO_AUTHENTICATION_MODES as readonly string[]).includes(rawMode)) {
    throw new ConfigurationError(
      'ADO_MCP_AUTHENTICATION must be "interactive" or "azcli".',
    );
  }

  return { organization, authentication: rawMode as AdoAuthenticationMode };
}

export function resolveAdoMcpEntry(projectRoot: string = process.cwd()): string {
  const entry = path.join(projectRoot, ...ADO_MCP_ENTRY);
  if (!existsSync(entry)) {
    throw new ConfigurationError(
      `${ADO_MCP_PACKAGE} is not installed. Run "npm ci" to install the pinned version.`,
    );
  }
  return entry;
}

/** Domains for the read-only test-case picker server; a subset of the chat domains. */
export const ADO_PICKER_MCP_DOMAINS = ["core", "work-items", "test-plans"] as const;

export function buildAdoMcpArgs(
  entry: string,
  organization: string,
  domains: readonly string[],
  authentication: AdoAuthenticationMode,
): string[] {
  return [entry, organization, "--domains", ...domains, "--authentication", authentication];
}

export function buildAdoMcpServerConfig(
  settings: AdoMcpSettings,
  entry: string = resolveAdoMcpEntry(),
): MCPStdioServerConfig {
  return {
    type: "stdio",
    command: process.execPath,
    args: buildAdoMcpArgs(entry, settings.organization, ADO_MCP_DOMAINS, settings.authentication),
    tools: ["*"],
  };
}

export function resolveCopilotDataDir(env: Env = process.env): string {
  const configured = env.COPILOT_DATA_DIR?.trim();
  if (!configured) {
    return path.join(os.homedir(), ".devops-testing-assistant", "copilot");
  }
  if (!path.isAbsolute(configured)) {
    throw new ConfigurationError("COPILOT_DATA_DIR must be an absolute path.");
  }
  return path.normalize(configured);
}
