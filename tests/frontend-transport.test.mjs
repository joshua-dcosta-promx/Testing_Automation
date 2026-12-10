import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const engineMod = require("../.test-build/src/lib/conversation-engine.js");
const reducer = require("../.test-build/src/lib/chat-reducer.js");
const prompt = require("../.test-build/src/lib/test-case-prompt.js");
const fd = require("../.test-build/src/lib/ai/functional-draft.js");
const { FLOWS } = require("../.test-build/src/lib/flows.js");

const frame = (event) => `data: ${JSON.stringify(event)}\n\n`;

function streamResponse(chunks, init = {}) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
    ...init,
  });
}

test("SSE parser handles split frames and CRLF", () => {
  const parser = new engineMod.SseParser();
  const all = `${frame({ type: "text", text: "Hel" })}${frame({ type: "text", text: "lo" })}data: {"type":"done"}\r\n\r\n`;
  const events = [];
  for (let i = 0; i < all.length; i += 7) events.push(...parser.push(all.slice(i, i + 7)));
  events.push(...parser.flush());
  assert.deepEqual(events, [
    { type: "text", text: "Hel" },
    { type: "text", text: "lo" },
    { type: "done" },
  ]);
});

test("SSE parser rejects malformed and unknown events", () => {
  assert.throws(() => new engineMod.SseParser().push("data: {oops\n\n"), /malformed/);
  assert.throws(() => new engineMod.SseParser().push(frame({ type: "nope" })), /unexpected/);
});

test("chat stream posts the API contract and dispatches events", async () => {
  const calls = [];
  const engine = engineMod.createConversationEngine(async (url, init) => {
    calls.push({ url, init });
    return streamResponse([frame({ type: "status", status: "Thinking" }), frame({ type: "done" })]);
  });
  const events = [];
  await engine.stream({
    conversationId: "abcdef0123456789",
    message: "hi",
    signal: new AbortController().signal,
    onEvent: (event) => events.push(event),
  });
  assert.equal(calls[0].url, "/api/chat");
  assert.deepEqual(JSON.parse(calls[0].init.body), { conversationId: "abcdef0123456789", message: "hi" });
  assert.deepEqual(events.map((event) => event.type), ["status", "done"]);
});

test("chat stream surfaces HTTP errors and truncated responses", async () => {
  const failing = engineMod.createConversationEngine(async () =>
    new Response(JSON.stringify({ ok: false, error: "Message is too long." }), { status: 413 }),
  );
  await assert.rejects(
    failing.stream({
      conversationId: "abcdef0123456789",
      message: "x",
      signal: new AbortController().signal,
      onEvent() {},
    }),
    (error) => error.message === "Message is too long." && error.status === 413,
  );
  const truncated = engineMod.createConversationEngine(async () => streamResponse([frame({ type: "text", text: "a" })]));
  await assert.rejects(
    truncated.stream({
      conversationId: "abcdef0123456789",
      message: "x",
      signal: new AbortController().signal,
      onEvent() {},
    }),
    /ended unexpectedly/,
  );
});

test("approval client sends decisions and explains stale requests", async () => {
  let body;
  const ok = engineMod.createConversationEngine(async (url, init) => {
    assert.equal(url, "/api/chat/approval");
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  await ok.approve("abcdef0123456789", "11111111-1111-4111-8111-111111111111", false);
  assert.deepEqual(body, {
    conversationId: "abcdef0123456789",
    requestId: "11111111-1111-4111-8111-111111111111",
    approved: false,
  });
  const conflict = engineMod.createConversationEngine(async () => new Response("", { status: 409 }));
  await assert.rejects(conflict.approve("abcdef0123456789", "x", true), /expired or was already decided/);
});

test("generated IDs satisfy the server conversation ID contract", () => {
  const id = engineMod.createId();
  assert.match(id, /^[A-Za-z0-9-]{16,80}$/);
  assert.notEqual(id, engineMod.createId());
});

const baseMessage = () => ({ id: "m", role: "assistant", text: "", timestamp: 0, payloads: [], pending: true });
const testCase = (over = {}) => ({
  id: "c1",
  title: "Login works",
  steps: ["Open", "Sign in"],
  expected: "Dashboard shown",
  priority: 2,
  storyReference: "Story 12",
  status: "pending",
  ...over,
});

test("message reducer accumulates stream data and selects every draft case", () => {
  let message = baseMessage();
  message = reducer.applyStreamEvent(message, { type: "status", status: "Working" });
  message = reducer.applyStreamEvent(message, { type: "text", text: "A" });
  message = reducer.applyStreamEvent(message, { type: "text", text: "B" });
  message = reducer.applyStreamEvent(message, { type: "source", source: "azure-devops" });
  message = reducer.applyStreamEvent(message, {
    type: "functional",
    answer: "x",
    storyIds: ["Story 12"],
    cases: [testCase(), testCase({ id: "c2" })],
  });
  assert.equal(message.text, "AB");
  assert.equal(message.status, undefined);
  assert.equal(message.source, "azure-devops");
  assert.deepEqual(message.payloads[0].selectedIds, ["c1", "c2"]);
  message = reducer.applyStreamEvent(message, { type: "done" });
  assert.equal(message.pending, false);
});

test("message reducer expires undecided approvals and reports empty turns", () => {
  let message = reducer.applyStreamEvent(baseMessage(), {
    type: "confirmation",
    requestId: "r",
    toolTitle: "t",
    description: "d",
  });
  assert.equal(message.payloads[0].state, "pending");
  message = reducer.finalizeMessage(message, { interrupted: true });
  assert.equal(message.payloads[0].state, "expired");
  assert.equal(message.interrupted, true);
  const empty = reducer.applyStreamEvent(baseMessage(), { type: "done" });
  assert.equal(empty.payloads[0].kind, "notice");
  const errored = reducer.applyStreamEvent(baseMessage(), { type: "error", message: "Boom" });
  assert.deepEqual(errored.payloads[0], { kind: "notice", tone: "error", message: "Boom" });
});

test("create-selected prompt includes all case fields and avoids draft detection", () => {
  const result = prompt.buildCreateSelectedCasesPrompt([
    testCase({ preconditions: "User exists" }),
    testCase({ id: "c2", title: "Logout", storyReference: "" }),
  ]);
  for (const field of [
    "Login works",
    "Story: Story 12",
    "Priority: 2",
    "Preconditions: User exists",
    "1. Open",
    "2. Sign in",
    "Expected result: Dashboard shown",
    "Logout",
    "Test Plan and Test Suite",
    "approval",
  ]) {
    assert.ok(result.includes(field), field);
  }
  assert.ok(!fd.isFunctionalDraftRequest(result));
  assert.ok(
    !fd.isFunctionalDraftRequest(
      prompt.buildCreateSelectedCasesPrompt([testCase({ title: "Draft functional tests for login" })]),
    ),
  );
});

test("six entry points have distinct IDs and valid examples", () => {
  assert.equal(FLOWS.length, 6);
  assert.equal(new Set(FLOWS.map((flow) => flow.id)).size, 6);
  for (const flow of FLOWS) assert.ok(flow.label && flow.description && flow.example.length < 6000);
  assert.ok(fd.isFunctionalDraftRequest(FLOWS.find((flow) => flow.id === "functional").example));
});
