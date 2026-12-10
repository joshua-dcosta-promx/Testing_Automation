# DevOps Testing Assistant

A Next.js chat assistant for Azure DevOps testing work (work items, repositories, pipelines, Test Plans and results), powered by the GitHub Copilot SDK and the official Azure DevOps MCP server.

> **Status:** Backend API, assistant instructions, functional test case drafting and the live chat UI implemented (Phases 3-5).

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
| `test` | Compile the tested TypeScript modules and run the offline `node:test` suite |

The tests use Node's built-in test runner and the existing TypeScript compiler; no additional test dependency is required. Test output is written to the ignored `.test-build/` directory. CI runs typecheck, lint, tests and build on the supported Node.js lines without Copilot or Azure DevOps credentials.

## Environment

See `.env.example`. It contains placeholders only; never commit real values.

| Name | Purpose |
|---|---|
| `ADO_ORGANIZATION` | Azure DevOps organization for the MCP process |
| `ADO_MCP_AUTHENTICATION` | `interactive` (default) or `azcli` |
| `COPILOT_DATA_DIR` | Optional private directory for SDK runtime data |
| `ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS` | Picker: required integer 10–1800; time allowed for interactive sign-in and each read |
| `ADO_PICKER_MAX_CASES_PER_SUITE` | Picker: required integer 1–10000; cases loaded per suite before truncation |
| `NODE_ENV` | Framework environment |

The Azure DevOps MCP server (`@azure-devops/mcp`) is an exact-pinned dependency in `package.json` and `package-lock.json`. The app launches the installed copy from `node_modules` with the current Node.js binary; nothing is downloaded at runtime. Upgrade it deliberately and re-validate.

## Project structure

```text
app/                  # Next.js App Router pages and API routes
  api/chat/           # chat SSE endpoint
  api/chat/approval/  # write-approval endpoint
  api/health/         # health endpoint
  api/picker/         # read-only test case picker endpoint
.github/workflows/    # credential-free CI checks
src/components/       # chat shell and message/approval/draft cards
src/lib/              # browser stream client, message reducer, entry points, prompts
src/lib/ai/           # Copilot SDK client/session, MCP config, approvals, queue
src/lib/ado/          # read-only test case picker MCP client, allowlist, parsers
src/lib/http/         # request guards (origin, body, cookie) and SSE encoding
src/types/            # shared types
tests/                # offline node:test coverage
```

## API

| Endpoint | Request | Behavior |
|---|---|---|
| `POST /api/chat` | JSON `{ conversationId, message }` | Server-sent events. `conversationId`: 16–80 letters, digits or hyphens; trimmed `message`: 1–6000 characters; body limit 16,384 bytes. Same-origin only (loopback allowed outside production). Sets an HttpOnly, SameSite=Lax, `Path=/`, one-year owner cookie (`Secure` in production). Requests for the same conversation run one at a time. |
| `POST /api/chat/approval` | JSON `{ conversationId, requestId, approved }` | `{ ok: true }` when a pending approval is resolved. Requires same origin and the owner cookie (403 otherwise); body limit 4,096 bytes; unknown, expired, reused or mismatched requests return 409. |
| `GET /api/health` | — | Reports whether the Copilot SDK started, whether Copilot is signed in and whether Azure DevOps settings are valid. Returns 503 if the SDK fails. It does not contact or prove access to Azure DevOps. |

Stream events are `data: <JSON>` frames: `text`, `status`, `confirmation` (`requestId`, `toolTitle`, `description`, optional `details`), `functional` (`answer`, `storyIds`, `cases`), `source` (`azure-devops` after a successful Azure DevOps tool call, otherwise `assistant`), `error` and a final `done`. Invalid requests fail with JSON `{ ok: false, error }` and a 4xx status before streaming starts.

Permissions: only Azure DevOps MCP tools are enabled. Tools the server marks read-only are approved automatically, once per call. Every other Azure DevOps tool call emits a `confirmation` and waits for an explicit decision; it is denied on timeout (10 minutes), cancel or disconnect. All other permission kinds are rejected.

Functional drafts: prompts that ask for functional tests or to generate, draft, create or design test cases request structured output `{ answer, testCases }`. The server validates it (answer up to 8000 characters; up to 30 cases; title up to 300; preconditions and expected result up to 1000; 1-20 steps of up to 1000 each; integer priority 1-4; story reference up to 100) and rejects malformed output with an `error` event. Valid cases get UUIDs and status `pending`; `expectedResults` becomes `expected` and story references are deduplicated into `storyIds`. A draft is never written to Azure DevOps; creating cases is a separate request that needs write approval. Requests to create already selected, reviewed or drafted test cases are not treated as new draft requests.

## Chat UI

The home page is a client-side chat shell with a collapsible sidebar (a drawer below 760px), six testing-flow entry points (sanity checks, functional tests, regression, user manuals, how-to storyboards, reports) whose example prompt is sent as a normal message, recent conversations, and a composer (Enter sends, Shift+Enter adds a new line; voice and attachments are shown as unavailable). Responses stream with status, source and timestamps. Cancel, switching conversations, starting a new conversation and Restart abort the in-flight request and ignore late events; Restart gives the conversation a new ID, so the server starts a new session. Conversations are kept in memory only and are lost on reload.

Approval cards send a one-time approve or deny to `/api/chat/approval`; cards that are no longer pending when a response ends are shown as inactive. Functional draft cards start with every case selected and support select/deselect, editing the first case title, rejecting the draft (local only) and creating the selected cases, which sends a new prompt with each case's title, story, priority, preconditions, steps and expected result and asks for the target Test Plan and Test Suite. The approval in the UI is not proof that Azure DevOps was changed; check the assistant's reported result.

## Test case picker

"Pick test cases" in the sidebar opens a dialog that walks Azure DevOps projects → test plans → suites → test cases and previews the steps of the selected cases. It is served by `POST /api/picker` (JSON `{ level, ... }` with `level` one of `projects`, `plans`, `suites`, `cases`, `steps`; same origin only; body limit 4,096 bytes; owner cookie issued if missing; calls run one at a time). Errors are returned as `{ ok: false, code, error }`; missing or invalid picker settings return 503 `not_configured`.

- Read-only: the picker uses its own MCP client (`@modelcontextprotocol/sdk`) to a separate `@azure-devops/mcp` process limited to the core, work-items and test-plans domains. Only an explicit allowlist of read tools with exact arguments can be called, and each tool must be marked read-only by the server or the picker refuses to start. It never writes to Azure DevOps.
- Sign-in: the picker process always uses interactive sign-in; a Microsoft sign-in window may open on the first request. No credentials are stored by the app. The identity belongs to the server process, so every user of one running app shares it. Any project that identity can access is listed.
- Limits: suite case lists stop at `ADO_PICKER_MAX_CASES_PER_SUITE` and the UI shows a truncation warning. Step details are requested in chunks of 200.
- Steps: shared steps and parameters are flagged but not expanded. Cases whose steps cannot be parsed are shown with an error and excluded from the selection.
- The selection is kept in browser memory only; nothing is executed yet.

Offline tests drive the picker client against a local fake MCP server (`tests/fixtures/fake-ado-mcp-server.mjs`) and never start the real Azure DevOps server. Live use against a real organization has not been verified and needs separate approval.

## Verification checklist

Run the local offline checks:

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

These checks do not authenticate to Copilot or Azure DevOps and do not verify a deployment. The following integration checks require an explicitly configured local account and a disposable Azure DevOps project:

- [ ] Chat/SSE: valid requests stream status, text and `done`; invalid IDs, oversized bodies and disallowed origins fail clearly.
- [ ] Cancellation: abort an in-flight turn and verify late events do not change the conversation.
- [ ] Session isolation: distinct owner/conversation pairs do not share pending approvals; concurrent turns for one key serialize; restart uses a fresh conversation.
- [ ] Permissions: read-only operations need no write prompt; mutation requests wait for approval and are denied unless approved; stale, reused and cross-owner request IDs fail.
- [ ] Functional cases: invalid schema fields, priorities and limits fail; drafting does not write to Azure DevOps; selected-case creation requires a separate approval and a successful MCP result.
- [ ] Truthfulness: authentication failures, timeouts, MCP errors and empty tool catalogs remain visible; health status is not presented as proof of Azure DevOps access; no sample data is represented as a real run.

The live integration checklist is not exercised by CI. Do not copy production credentials or real organization, project, work-item or test data into CI.

## Limitations

- Passing build checks does not verify Copilot or Azure DevOps authentication or any live integration. A real read-only Azure DevOps request is needed to confirm access.
- The owner cookie partitions a conversation; it is not user authentication. Sessions, request queues and pending approvals are held in memory in a single server process and are not shared across instances.
- The `source` marker reflects tool execution, not validation of every fact in a response.
- Read-only auto-approval relies on the Azure DevOps MCP server's `readOnly` metadata. This is not a substitute for authorization or audit controls.
