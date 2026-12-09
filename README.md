# DevOps Testing Assistant

A Next.js chat assistant for Azure DevOps testing work (work items, repositories, pipelines, Test Plans and results), powered by the GitHub Copilot SDK and the official Azure DevOps MCP server.

> **Status:** Phase 2 scaffold only. Backend routes, assistant instructions and UI features are not implemented yet.

## Requirements

- Node.js `^20.19.0` or `>=22.12.0`
- Local GitHub Copilot authentication (used by `@github/copilot-sdk`)
- Access to an Azure DevOps organization and project (interactive Microsoft sign-in or Azure CLI)

## Setup

```bash
npm ci
cp .env.example .env.local   # then fill in your own values locally
npm run dev
```

## Scripts

| Script | Command |
|---|---|
| `dev` | `next dev` |
| `build` | `next build` |
| `start` | `next start` |
| `lint` | `next lint` |
| `typecheck` | `tsc --noEmit` |

No automated test framework is configured yet.

## Environment

See `.env.example`. It contains placeholders only; never commit real values.

| Name | Purpose |
|---|---|
| `ADO_ORGANIZATION` | Azure DevOps organization for the MCP process |
| `ADO_MCP_AUTHENTICATION` | `interactive` (default) or `azcli` |
| `COPILOT_DATA_DIR` | Optional private directory for SDK runtime data |
| `NODE_ENV` | Framework environment |

The Azure DevOps MCP server is launched via `npx @azure-devops/mcp@latest`. This version is not pinned by the lockfile; pin and validate it for reproducible deployments.

## Project structure

```text
app/                  # Next.js App Router pages and API routes
  api/chat/           # chat SSE endpoint (planned)
  api/chat/approval/  # write-approval endpoint (planned)
  api/health/         # health endpoint (planned)
src/components/       # UI components (planned)
src/lib/ai/           # Copilot SDK and MCP configuration (planned)
src/types/            # shared types (planned)
```

## Limitations

Passing build checks does not verify Copilot or Azure DevOps authentication or any live integration.
