import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const guards = require("../.test-build/src/lib/http/request-guards.js");
const { PendingPermissionRegistry } = require("../.test-build/src/lib/ai/pending-permissions.js");
const { KeyedSerialQueue } = require("../.test-build/src/lib/ai/request-queue.js");
const { deriveSessionId } = require("../.test-build/src/lib/ai/session-id.js");
const { summarizePermissionArgs } = require("../.test-build/src/lib/ai/permission-details.js");
const mcp = require("../.test-build/src/lib/ai/mcp-config.js");
const { encodeSseEvent } = require("../.test-build/src/lib/http/sse.js");

const req = (headers, body) =>
  new Request("http://localhost:3000/api/chat", { method: "POST", headers, body });

test("origin check accepts same-origin and development loopback only", () => {
  const ok = req({ origin: "https://app.example.com", host: "app.example.com" });
  guards.assertSameOrigin(ok, "production");
  assert.throws(
    () => guards.assertSameOrigin(req({ origin: "https://evil.example", host: "app.example.com" }), "production"),
    { status: 403 },
  );
  assert.throws(() => guards.assertSameOrigin(req({ host: "app.example.com" }), "production"), { status: 403 });
  guards.assertSameOrigin(req({ origin: "http://127.0.0.1:3000", host: "localhost:3001" }), "development");
  assert.throws(
    () => guards.assertSameOrigin(req({ origin: "http://127.0.0.1:3000", host: "localhost:3001" }), "production"),
    { status: 403 },
  );
  assert.throws(
    () => guards.assertSameOrigin(req({ origin: "http://localhost:3000", host: "app.example.com" }), "development"),
    { status: 403 },
  );
});

test("JSON body reader enforces content type, size and parsing", async () => {
  await assert.rejects(guards.readJsonBody(req({ "content-type": "text/plain" }, "{}"), 10), { status: 415 });
  await assert.rejects(
    guards.readJsonBody(req({ "content-type": "application/json" }, "x".repeat(11)), 10),
    { status: 413 },
  );
  await assert.rejects(guards.readJsonBody(req({ "content-type": "application/json" }, "{bad"), 100), { status: 400 });
  assert.deepEqual(
    await guards.readJsonBody(req({ "content-type": "application/json; charset=utf-8" }, '{"a":1}'), 100),
    { a: 1 },
  );
});

test("chat and approval fields are validated and normalized", () => {
  const cid = "abcdefgh-12345678";
  assert.deepEqual(guards.parseChatRequest({ conversationId: cid, message: "  hi  " }), {
    conversationId: cid,
    message: "hi",
  });
  assert.throws(() => guards.parseChatRequest({ conversationId: "short", message: "hi" }), { status: 400 });
  assert.throws(() => guards.parseChatRequest({ conversationId: cid, message: "   " }), { status: 400 });
  assert.throws(() => guards.parseChatRequest({ conversationId: cid, message: "x".repeat(6001) }), { status: 400 });
  guards.parseChatRequest({ conversationId: cid, message: "x".repeat(6000) });
  assert.throws(() => guards.parseChatRequest([]), { status: 400 });
  const rid = "123e4567-e89b-42d3-a456-426614174000";
  assert.deepEqual(guards.parseApprovalRequest({ conversationId: cid, requestId: rid, approved: false }), {
    conversationId: cid,
    requestId: rid,
    approved: false,
  });
  assert.throws(
    () => guards.parseApprovalRequest({ conversationId: cid, requestId: rid, approved: "yes" }),
    { status: 400 },
  );
  assert.throws(
    () => guards.parseApprovalRequest({ conversationId: cid, requestId: "nope", approved: true }),
    { status: 400 },
  );
});

test("owner cookie flags and parsing follow environment", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const dev = guards.buildOwnerCookie(id, "development");
  assert.match(dev, /HttpOnly/);
  assert.match(dev, /SameSite=Lax/);
  assert.match(dev, /Path=\//);
  assert.match(dev, /Max-Age=31536000/);
  assert.doesNotMatch(dev, /Secure/);
  assert.match(guards.buildOwnerCookie(id, "production"), /; Secure$/);
  assert.equal(guards.readOwnerId(req({ cookie: `a=b; dta_owner=${id.toUpperCase()}` })), id);
  assert.equal(guards.readOwnerId(req({ cookie: "dta_owner=not-a-uuid" })), null);
});

test("permission decisions are one-time and owner/conversation bound", async () => {
  const reg = new PendingPermissionRegistry(1000);
  const owner = { ownerId: "o1", conversationId: "c1", sessionId: "s1" };
  const pending = reg.register(owner);
  assert.equal(reg.resolve(pending.requestId, { ownerId: "o2", conversationId: "c1" }, true), false);
  assert.equal(reg.resolve(pending.requestId, { ownerId: "o1", conversationId: "c2" }, true), false);
  assert.equal(reg.resolve(pending.requestId, { ownerId: "o1", conversationId: "c1" }, true), true);
  assert.equal(await pending.decision, true);
  assert.equal(reg.resolve(pending.requestId, { ownerId: "o1", conversationId: "c1" }, true), false);
  assert.equal(reg.size, 0);
});

test("permission decisions deny on timeout, abort and session cancellation", async () => {
  const reg = new PendingPermissionRegistry(20);
  const owner = { ownerId: "o", conversationId: "c", sessionId: "s" };
  assert.equal(await reg.register(owner).decision, false);
  const controller = new AbortController();
  const aborted = reg.register(owner, controller.signal);
  controller.abort();
  assert.equal(await aborted.decision, false);
  const reg2 = new PendingPermissionRegistry(10_000);
  const cancelled = reg2.register(owner);
  reg2.denyAllForSession("s");
  assert.equal(await cancelled.decision, false);
  assert.equal(reg2.resolve(cancelled.requestId, owner, true), false);
});

test("same-key requests serialize in order while other keys run independently", async () => {
  const queue = new KeyedSerialQueue();
  const log = [];
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const a = queue.run("k", async () => {
    await wait(30);
    log.push("a");
  });
  const b = queue.run("k", async () => {
    log.push("b");
    throw new Error("expected");
  });
  const c = queue.run("k", async () => {
    log.push("c");
  });
  const other = queue.run("z", async () => {
    log.push("z");
  });
  await a;
  await assert.rejects(b);
  await c;
  await other;
  assert.deepEqual(log, ["z", "a", "b", "c"]);
  await wait(0);
  assert.equal(queue.size, 0);
});

test("session IDs are deterministic and owner-bound", () => {
  const a = deriveSessionId("o1", "c1");
  assert.match(a, /^devops-[0-9a-f]{64}$/);
  assert.equal(a, deriveSessionId("o1", "c1"));
  assert.notEqual(a, deriveSessionId("o2", "c1"));
});

test("approval details are allowlisted, truncated and capped", () => {
  const details = summarizePermissionArgs({
    project: "P",
    token: "secret",
    title: "t".repeat(500),
    fields: { a: 1 },
    id: 5,
    planId: 1,
    suiteId: 2,
    testCaseId: 3,
    workItemId: 4,
    team: "x",
  });
  assert.equal(details.length, 6);
  assert.ok(!details.some((item) => item.includes("secret")));
  assert.ok(details.find((item) => item.startsWith("Title:")).length <= 130);
  assert.deepEqual(summarizePermissionArgs(null), []);
});

test("MCP configuration rejects placeholders and invalid authentication modes", () => {
  assert.throws(() => mcp.readAdoMcpSettings({}), mcp.ConfigurationError);
  assert.throws(() => mcp.readAdoMcpSettings({ ADO_ORGANIZATION: "your-organization" }), mcp.ConfigurationError);
  assert.throws(() => mcp.readAdoMcpSettings({ ADO_ORGANIZATION: "a b" }), mcp.ConfigurationError);
  assert.throws(
    () => mcp.readAdoMcpSettings({ ADO_ORGANIZATION: "org", ADO_MCP_AUTHENTICATION: "pat" }),
    mcp.ConfigurationError,
  );
  const settings = mcp.readAdoMcpSettings({ ADO_ORGANIZATION: "contoso" });
  assert.deepEqual(settings, { organization: "contoso", authentication: "interactive" });
  const config = mcp.buildAdoMcpServerConfig(settings, "/fake/entry.js");
  assert.equal(config.command, process.execPath);
  assert.deepEqual(config.args.slice(0, 2), ["/fake/entry.js", "contoso"]);
  assert.ok(!config.args.some((arg) => arg.includes("@latest") || arg === "-y"));
  assert.throws(() => mcp.resolveAdoMcpEntry("/definitely/missing"), mcp.ConfigurationError);
  assert.ok(mcp.resolveAdoMcpEntry(process.cwd()).endsWith("index.js"));
  assert.deepEqual(config.args.slice(-2), ["--authentication", "interactive"]);
  assert.throws(() => mcp.resolveCopilotDataDir({ COPILOT_DATA_DIR: "relative" }), mcp.ConfigurationError);
});

test("SSE event encoding uses the expected framing", () => {
  assert.equal(new TextDecoder().decode(encodeSseEvent({ type: "done" })), 'data: {"type":"done"}\n\n');
});
