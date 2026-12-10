import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createD365Client, toCaseInputs, D365ClientError } = require("../.test-build/src/lib/d365-client.js");

const streamResponse = (chunks, status = 200) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
    { status, headers: { "Content-Type": "text/event-stream" } },
  );

test("toCaseInputs keeps usable cases with steps and drops step kinds", () => {
  const inputs = toCaseInputs([
    { id: 1, title: "A", revision: 2, priority: 1, warnings: ["shared"], error: null,
      steps: [{ index: 1, kind: "sharedSteps", action: "", expected: "", sharedStepsId: 9 }] },
    { id: 2, title: "B", revision: 1, priority: null, warnings: [], error: "unreadable", steps: [] },
    { id: 3, title: "C", revision: 1, priority: null, warnings: [], error: null, steps: [] },
  ]);
  assert.deepEqual(inputs, [
    { id: 1, title: "A", revision: 2, steps: [{ index: 1, action: "", expected: "" }], warnings: ["shared"] },
  ]);
});

test("run posts an approved body and parses events split across chunks", async () => {
  let sent;
  const client = createD365Client(async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return streamResponse(['data: {"type":"status","status":"x"}\n', '\ndata: {"type":"do', 'ne"}\n\n']);
  });
  const events = [];
  await client.run([{ caseId: 1 }], (event) => events.push(event));
  assert.equal(sent.url, "/api/d365/run");
  assert.equal(sent.body.approved, true);
  assert.deepEqual(events.map((event) => event.type), ["status", "done"]);
});

test("run reports truncated streams, unknown events and server errors", async () => {
  const truncated = createD365Client(async () => streamResponse(['data: {"type":"status","status":"x"}\n\n']));
  await assert.rejects(truncated.run([], () => undefined), /ended unexpectedly/);

  const unknown = createD365Client(async () => streamResponse(['data: {"type":"eval"}\n\n']));
  await assert.rejects(unknown.run([], () => undefined), /unknown event/);

  const busy = createD365Client(async () =>
    Response.json({ ok: false, code: "busy", error: "A test run is already in progress." }, { status: 409 }),
  );
  await assert.rejects(busy.run([], () => undefined), (error) => error instanceof D365ClientError && error.code === "busy");
});

test("generate validates the response shape", async () => {
  const ok = createD365Client(async () => Response.json({ ok: true, scripts: [], failures: [{ caseId: 1, error: "x" }] }));
  assert.equal((await ok.generate([])).failures.length, 1);
  const bad = createD365Client(async () => Response.json({ ok: true }));
  await assert.rejects(bad.generate([]), /unexpected response/);
  const unconfigured = createD365Client(async () =>
    Response.json({ ok: false, code: "not_configured", error: "D365_BASE_URL is not configured." }, { status: 503 }),
  );
  await assert.rejects(unconfigured.generate([]), (error) => error.code === "not_configured" && /D365_BASE_URL/.test(error.message));
});