import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const allowlist = require("../.test-build/src/lib/ado/picker-allowlist.js");
const { readPickerSettings } = require("../.test-build/src/lib/ado/picker-config.js");
const { PickerError } = require("../.test-build/src/lib/ado/picker-errors.js");
const parsers = require("../.test-build/src/lib/ado/picker-parsers.js");
const service = require("../.test-build/src/lib/ado/picker-service.js");
const { parsePickerRequest } = require("../.test-build/src/lib/ado/picker-request.js");
const { PickerMcpClient, readJsonResult, buildPickerServerParameters } = require(
  "../.test-build/src/lib/ado/picker-mcp-client.js",
);

const FAKE_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-ado-mcp-server.mjs");
const { pickerCalls, assertAllowedCall } = allowlist;

const fakeClient = (scenario, timeoutMs = 10_000, extraEnv = {}) =>
  new PickerMcpClient(
    { command: process.execPath, args: [FAKE_SERVER], env: { FAKE_ADO_SCENARIO: scenario, ...extraEnv } },
    timeoutMs,
  );

const pickerCode = (code) => (error) => error instanceof PickerError && error.code === code;

// ---------------------------------------------------------------------------
// Allowlist
// ---------------------------------------------------------------------------

test("allowlist accepts every call the picker builds", () => {
  for (const call of [
    pickerCalls.listProjects(0),
    pickerCalls.listProjects(200),
    pickerCalls.listPlans("Proj"),
    pickerCalls.listPlans("Proj", "tok"),
    pickerCalls.listSuites("Proj", 1, "tok"),
    pickerCalls.listCases("Proj", 1, 2),
    pickerCalls.getSteps("Proj", [1, 2, 3]),
  ]) {
    assertAllowedCall(call.name, call.arguments);
  }
});

test("allowlist rejects other tools, actions, extra arguments and unsafe values", () => {
  const rejects = (name, args) => assert.throws(() => assertAllowedCall(name, args), pickerCode("invalid_request"));
  rejects("wit_create_work_item", {});
  rejects("testplan", { action: "create_test_plan", project: "Proj" });
  rejects("testplan", { action: "list_plans", project: "Proj", filterActivePlans: false });
  rejects("testplan", { action: "list_plans", project: "Proj", filterActivePlans: true, extra: 1 });
  rejects("testplan", { action: "list_cases", project: "Proj", planId: 1 });
  rejects("testplan", { action: "list_suites", project: " Proj", planId: 1 });
  rejects("testplan", { action: "list_suites", project: "Proj", planId: 1.5 });
  rejects("core_list_projects", { stateFilter: "all", top: 100, skip: 0 });
  rejects("core_list_projects", { stateFilter: "wellFormed", top: 100, skip: 50 });
  rejects("wit_work_item", { action: "update", project: "Proj", ids: [1], fields: [...allowlist.STEP_FIELDS] });
  rejects("wit_work_item", { action: "get_batch", ids: [1], fields: [...allowlist.STEP_FIELDS] });
  rejects("wit_work_item", { action: "get_batch", project: "Proj", ids: [1, 1], fields: [...allowlist.STEP_FIELDS] });
  rejects("wit_work_item", { action: "get_batch", project: "Proj", ids: [1], fields: ["System.Title"] });
  const tooMany = Array.from({ length: 201 }, (_, index) => index + 1);
  rejects("wit_work_item", { action: "get_batch", project: "Proj", ids: tooMany, fields: [...allowlist.STEP_FIELDS] });
});

test("read-only verification requires every allowed tool to be marked read-only", () => {
  const safe = allowlist.ALLOWED_TOOL_NAMES.map((name) => ({ name, annotations: { readOnlyHint: true } }));
  allowlist.verifyReadOnlyTools(safe);
  assert.throws(() => allowlist.verifyReadOnlyTools(safe.slice(1)), pickerCode("unsafe_server"));
  assert.throws(
    () => allowlist.verifyReadOnlyTools([...safe.slice(1), { name: safe[0].name }]),
    pickerCode("unsafe_server"),
  );
  assert.throws(
    () =>
      allowlist.verifyReadOnlyTools([
        ...safe.slice(1),
        { name: safe[0].name, annotations: { readOnlyHint: true, destructiveHint: true } },
      ]),
    pickerCode("unsafe_server"),
  );
});

// ---------------------------------------------------------------------------
// Configuration and request parsing
// ---------------------------------------------------------------------------

test("picker settings have no defaults and validate ranges", () => {
  const base = { ADO_ORGANIZATION: "example-org" };
  assert.throws(() => readPickerSettings(base), /ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS is not configured/);
  assert.throws(
    () => readPickerSettings({ ...base, ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS: "60" }),
    /ADO_PICKER_MAX_CASES_PER_SUITE is not configured/,
  );
  const full = { ...base, ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS: "60", ADO_PICKER_MAX_CASES_PER_SUITE: "250" };
  assert.deepEqual(readPickerSettings(full), { organization: "example-org", timeoutMs: 60_000, maxCasesPerSuite: 250 });
  assert.throws(() => readPickerSettings({ ...full, ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS: "5" }), /between 10 and 1800/);
  assert.throws(() => readPickerSettings({ ...full, ADO_PICKER_SIGN_IN_TIMEOUT_SECONDS: "1e3" }), /whole number/);
  assert.throws(() => readPickerSettings({ ...full, ADO_PICKER_MAX_CASES_PER_SUITE: "0" }), /between 1 and 10000/);
  assert.throws(() => readPickerSettings({ ...full, ADO_ORGANIZATION: "" }), /ADO_ORGANIZATION is not configured/);
});

test("picker always launches the ADO server with interactive sign-in and picker domains", () => {
  const params = buildPickerServerParameters(
    { organization: "example-org", timeoutMs: 1000, maxCasesPerSuite: 1 },
    "/fake/entry.js",
  );
  assert.deepEqual(params.args, [
    "/fake/entry.js",
    "example-org",
    "--domains",
    "core",
    "work-items",
    "test-plans",
    "--authentication",
    "interactive",
  ]);
});

test("picker request parser accepts exact shapes only", () => {
  assert.deepEqual(parsePickerRequest({ level: "projects" }), { level: "projects" });
  assert.deepEqual(parsePickerRequest({ level: "cases", project: "P", planId: 1, suiteId: 2 }), {
    level: "cases",
    project: "P",
    planId: 1,
    suiteId: 2,
  });
  assert.deepEqual(parsePickerRequest({ level: "steps", project: "P", ids: [3, 4] }).ids, [3, 4]);
  const bad = [
    null,
    [],
    { level: "delete" },
    { level: "projects", extra: true },
    { level: "plans" },
    { level: "plans", project: "" },
    { level: "suites", project: "P", planId: "1" },
    { level: "cases", project: "P", planId: 1 },
    { level: "steps", project: "P", ids: [] },
    { level: "steps", project: "P", ids: [1, 1] },
    { level: "steps", project: "P", ids: Array.from({ length: 201 }, (_, i) => i + 1) },
  ];
  for (const body of bad) assert.throws(() => parsePickerRequest(body), pickerCode("invalid_request"));
});

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

test("page parsers reject malformed payloads", () => {
  assert.throws(() => parsers.parseProjectsPage({}), pickerCode("unexpected_response"));
  assert.throws(() => parsers.parsePlansPage({ testPlans: [{ id: "1", name: "x" }] }), pickerCode("unexpected_response"));
  assert.throws(() => parsers.parseCasesPage({ testCases: [{ workItem: { id: 1 } }] }), pickerCode("unexpected_response"));
  assert.throws(
    () => parsers.parsePlansPage({ testPlans: [], continuationToken: 5 }),
    pickerCode("unexpected_response"),
  );
});

test("suite parser flattens the tree with parent links and depth", () => {
  const page = parsers.parseSuitesPage({
    testSuites: [{ id: 1, name: "Root", children: [{ id: 2, name: "A", children: [{ id: 3, name: "B" }] }] }],
  });
  assert.deepEqual(
    page.items.map((suite) => [suite.id, suite.parentSuiteId, suite.depth]),
    [
      [1, null, 0],
      [2, 1, 1],
      [3, 2, 2],
    ],
  );
});

test("steps parser converts formatted text and flags shared steps and parameters", () => {
  const parsed = parsers.parseStepsXml(
    '<steps id="0"><step id="1" type="ActionStep"><parameterizedString isformatted="true">&lt;P&gt;Open &amp;amp; check&lt;BR/&gt;line two&lt;/P&gt;</parameterizedString><parameterizedString isformatted="true">Done</parameterizedString><description/></step><compref id="2" ref="77"><step id="3" type="ActionStep"><parameterizedString isformatted="false">Use @user</parameterizedString><parameterizedString/></step></compref></steps>',
  );
  assert.equal(parsed.sharedSteps, true);
  assert.equal(parsed.parameters, true);
  assert.deepEqual(
    parsed.steps.map((step) => [step.index, step.kind, step.action, step.expected]),
    [
      [1, "step", "Open & check\nline two", "Done"],
      [2, "sharedSteps", "Shared steps #77 (not expanded)", ""],
      [3, "step", "Use @user", ""],
    ],
  );
  assert.equal(parsers.parseStepsXml('<steps><step type="ActionStep"><parameterizedString>mail me@example.com</parameterizedString></step></steps>').parameters, false);
});

test("steps parser rejects unknown structure and limits", () => {
  const rejects = (xml) => assert.throws(() => parsers.parseStepsXml(xml), parsers.StepsFormatError);
  rejects("<steps><script/></steps>");
  rejects('<steps><step type="Other"></step></steps>');
  rejects('<steps><step type="ActionStep"><parameterizedString>a</parameterizedString>');
  rejects("plain text");
  rejects(`<steps><step type="ActionStep"><parameterizedString>${"a".repeat(1001)}</parameterizedString></step></steps>`);
  rejects(`<steps>${'<step type="ActionStep"/>'.repeat(101)}</steps>`);
});

test("case details keep request order and mark unreadable steps without partial data", () => {
  const row = (id, steps, type = "Test Case") => ({
    id,
    fields: { "System.WorkItemType": type, "System.Title": `T${id}`, "System.Rev": 2, "Microsoft.VSTS.TCM.Steps": steps },
  });
  const details = parsers.parseCaseDetails(
    [row(2, "<steps><bad/></steps>"), row(1, '<steps><step type="ActionStep"/></steps>'), row(3, "")],
    [1, 2, 3],
  );
  assert.deepEqual(details.map((detail) => detail.id), [1, 2, 3]);
  assert.equal(details[0].error, null);
  assert.equal(details[0].priority, null);
  assert.match(details[1].error, /Steps could not be read/);
  assert.deepEqual(details[1].steps, []);
  assert.deepEqual(details[2].warnings, [parsers.NO_STEPS_WARNING]);
  assert.throws(() => parsers.parseCaseDetails([row(1, "", "Bug")], [1]), pickerCode("invalid_request"));
  assert.throws(() => parsers.parseCaseDetails([row(1, "")], [1, 2]), pickerCode("unexpected_response"));
});

// ---------------------------------------------------------------------------
// Service pagination (in-memory caller)
// ---------------------------------------------------------------------------

function scriptedCaller(handler) {
  const calls = [];
  return {
    calls,
    async call(call) {
      assertAllowedCall(call.name, call.arguments);
      calls.push(call.arguments);
      return handler(call.arguments);
    },
  };
}

test("service paginates plans and stops on repeated tokens", async () => {
  const caller = scriptedCaller((args) =>
    args.continuationToken ? { testPlans: [{ id: 2, name: "B" }] } : { testPlans: [{ id: 1, name: "A" }], continuationToken: "t" },
  );
  assert.deepEqual((await service.listPlans(caller, "P")).map((plan) => plan.id), [1, 2]);

  const looping = scriptedCaller(() => ({ testPlans: [], continuationToken: "same" }));
  await assert.rejects(service.listPlans(looping, "P"), /repeated a continuation token/);
});

test("service truncates case listings at the configured limit", async () => {
  const pages = { undefined: [[1, 2], "a"], a: [[3, 4], "b"], b: [[5], undefined] };
  const caller = scriptedCaller((args) => {
    const [ids, next] = pages[String(args.continuationToken)];
    return { testCases: ids.map((id) => ({ workItem: { id, name: `C${id}` } })), continuationToken: next };
  });
  const limited = await service.listCases(caller, "P", 1, 2, 3);
  assert.deepEqual(limited, {
    items: [1, 2, 3].map((id) => ({ id, name: `C${id}` })),
    truncated: true,
    limit: 3,
  });
  assert.equal(caller.calls.length, 2);
  const all = await service.listCases(caller, "P", 1, 2, 5);
  assert.equal(all.truncated, false);
  assert.equal(all.items.length, 5);
});

// ---------------------------------------------------------------------------
// Browser fetch client
// ---------------------------------------------------------------------------

test("picker fetch client chunks step requests and surfaces server errors", async () => {
  const { createPickerClient, PickerClientError } = require("../.test-build/src/lib/picker-client.js");
  const bodies = [];
  const client = createPickerClient(async (url, init) => {
    assert.equal(url, "/api/picker");
    assert.equal(init.credentials, "same-origin");
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.level === "plans") {
      return new Response(JSON.stringify({ ok: false, code: "not_configured", error: "Set it." }), { status: 503 });
    }
    if (body.level === "suites") return new Response(JSON.stringify({ ok: true, level: "plans", items: [] }));
    return new Response(
      JSON.stringify({ ok: true, level: "steps", items: body.ids.map((id) => ({ id })) }),
    );
  });
  const ids = Array.from({ length: 450 }, (_, index) => index + 1);
  const details = await client.getCaseDetails("P", ids);
  assert.equal(details.length, 450);
  assert.deepEqual(bodies.map((body) => body.ids.length), [200, 200, 50]);
  await assert.rejects(
    client.listPlans("P"),
    (error) => error instanceof PickerClientError && error.code === "not_configured" && error.status === 503,
  );
  await assert.rejects(client.listSuites("P", 1), (error) => error.code === "unexpected_response");
});

// ---------------------------------------------------------------------------
// Real MCP client against the local fake server (loopback stdio only)
// ---------------------------------------------------------------------------

test("tool results must be JSON text and errors are clipped", () => {
  assert.deepEqual(readJsonResult({ content: [{ type: "text", text: "[1]" }] }), [1]);
  assert.throws(() => readJsonResult({ content: [{ type: "image" }] }), pickerCode("unexpected_response"));
  assert.throws(() => readJsonResult({ content: [{ type: "text", text: "nope" }] }), pickerCode("unexpected_response"));
  assert.throws(
    () => readJsonResult({ isError: true, content: [{ type: "text", text: "x".repeat(1000) }] }),
    (error) => error.code === "upstream_error" && error.message.length < 400,
  );
});

test("client lists every level from the fake server", async (t) => {
  const client = fakeClient("ok");
  t.after(() => client.close());
  const projects = await service.listProjects(client);
  assert.equal(projects.length, 103);
  assert.deepEqual((await service.listPlans(client, "Project 1")).map((plan) => plan.id), [1, 2, 3]);
  const suites = await service.listSuites(client, "Project 1", 1);
  assert.deepEqual(suites.map((suite) => [suite.id, suite.depth]), [[10, 0], [11, 1], [12, 2]]);
  const cases = await service.listCases(client, "Project 1", 1, 10, 4);
  assert.deepEqual(cases.items.map((item) => item.id), [101, 102, 103, 104]);
  assert.equal(cases.truncated, true);
  const details = await service.getCaseDetails(client, "Project 1", [101, 104, 105]);
  assert.deepEqual(details[0].steps.map((step) => step.kind), ["step", "sharedSteps", "step"]);
  assert.equal(details[0].steps[0].action, "Open the Accounts page");
  assert.deepEqual(details[0].warnings, [parsers.SHARED_STEPS_WARNING, parsers.PARAMETERS_WARNING]);
  assert.match(details[1].error, /Unsupported element/);
  assert.deepEqual(details[2].warnings, [parsers.NO_STEPS_WARNING]);
  await assert.rejects(service.listPlans(client, "Bad JSON"), pickerCode("unexpected_response"));
});

test("client refuses calls outside the allowlist before contacting the server", async (t) => {
  const client = fakeClient("ok");
  t.after(() => client.close());
  await assert.rejects(client.call({ name: "wit_create_work_item", arguments: {} }), pickerCode("invalid_request"));
});

test("client refuses servers that do not mark tools read-only", async (t) => {
  for (const scenario of ["write-annotations", "missing-tool"]) {
    const client = fakeClient(scenario);
    t.after(() => client.close());
    await assert.rejects(service.listProjects(client), pickerCode("unsafe_server"));
  }
});

test("client reports upstream errors with a clipped message", async (t) => {
  const client = fakeClient("error");
  t.after(() => client.close());
  await assert.rejects(
    service.listProjects(client),
    (error) => error.code === "upstream_error" && /TF401019/.test(error.message) && error.message.length < 400,
  );
});

test("client reports a timeout when the server does not answer in time", async (t) => {
  const client = fakeClient("slow", 300);
  t.after(() => client.close());
  await assert.rejects(service.listProjects(client), pickerCode("timeout"));
});

test("client restarts the server after it exits", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "picker-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "crashed");
  const client = fakeClient("crash-once", 5000, { FAKE_ADO_CRASH_MARKER: marker });
  t.after(() => client.close());
  await assert.rejects(service.listProjects(client), pickerCode("unavailable"));
  assert.ok(existsSync(marker));
  assert.equal((await service.listProjects(client)).length, 103);
});
