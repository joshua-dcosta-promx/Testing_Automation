import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { readD365Settings } = require("../.test-build/src/lib/d365/d365-config.js");
const { ConfigurationError } = require("../.test-build/src/lib/ai/mcp-config.js");
const schema = require("../.test-build/src/lib/d365/script-schema.js");
const generator = require("../.test-build/src/lib/d365/script-generator.js");
const { runScripts, SCRIPTS_FOLDER_NAME, summarizeError } = require("../.test-build/src/lib/d365/runner.js");
const { parseGenerateRequest, parseRunRequest, assertLoopbackRequest } = require(
  "../.test-build/src/lib/d365/d365-request.js",
);
const { HttpError } = require("../.test-build/src/lib/http/request-guards.js");

const { D365ScriptError } = schema;
const BASE = "https://contoso.example.test/main.aspx?appid=placeholder";

const root = path.resolve(tmpdir(), "d365-config-placeholder");
const validEnv = () => ({
  D365_BASE_URL: BASE,
  D365_BROWSER_PROFILE_DIR: path.join(root, "profile"),
  D365_RESULTS_DIR: path.join(root, "results"),
  D365_SIGN_IN_TIMEOUT_SECONDS: "120",
  D365_ACTION_TIMEOUT_SECONDS: "15",
  D365_GENERATION_TIMEOUT_SECONDS: "60",
  D365_MAX_CASES_PER_RUN: "5",
});

const action = (overrides = {}) => ({
  stepIndex: 1,
  description: "Open accounts",
  kind: "click",
  target: { by: "role", role: "link", value: "Accounts" },
  text: "",
  ...overrides,
});

const script = (caseId, actions = [action()]) => ({
  caseId,
  caseTitle: `Case ${caseId}`,
  caseRevision: 3,
  actions,
  notes: "",
});

const caseInput = (id = 7) => ({
  id,
  title: "Create account",
  revision: 2,
  steps: [
    { index: 1, action: "Open Accounts", expected: "Account list is shown" },
    { index: 2, action: "Click New", expected: "" },
  ],
  warnings: [],
});

const scriptError = (pattern) => (error) => error instanceof D365ScriptError && pattern.test(error.message);

// ---------- configuration ----------

test("readD365Settings accepts a complete configuration and converts timeouts", () => {
  const settings = readD365Settings(validEnv());
  assert.equal(settings.origin, "https://contoso.example.test");
  assert.equal(settings.signInTimeoutMs, 120_000);
  assert.equal(settings.actionTimeoutMs, 15_000);
  assert.equal(settings.generationTimeoutMs, 60_000);
  assert.equal(settings.maxCasesPerRun, 5);
});

test("readD365Settings requires every value and rejects unsafe ones", () => {
  for (const key of Object.keys(validEnv())) {
    const env = validEnv();
    delete env[key];
    assert.throws(() => readD365Settings(env), ConfigurationError, `missing ${key}`);
  }
  const bad = [
    { D365_BASE_URL: "http://contoso.example.test" },
    { D365_BASE_URL: "https://user:pw@contoso.example.test" },
    { D365_BASE_URL: "https://contoso.example.test/#x" },
    { D365_BROWSER_PROFILE_DIR: "relative/profile" },
    { D365_RESULTS_DIR: path.join(root, "profile", "results") },
    { D365_SIGN_IN_TIMEOUT_SECONDS: "5" },
    { D365_ACTION_TIMEOUT_SECONDS: "301" },
    { D365_GENERATION_TIMEOUT_SECONDS: "abc" },
    { D365_MAX_CASES_PER_RUN: "0" },
  ];
  for (const override of bad) {
    assert.throws(() => readD365Settings({ ...validEnv(), ...override }), ConfigurationError, JSON.stringify(override));
  }
});

// ---------- script schema ----------

test("validateActions accepts each supported action shape", () => {
  const actions = schema.validateActions([
    action({ kind: "navigate", target: { by: "none", role: "", value: "" }, text: "/main.aspx?pagetype=entitylist" }),
    action(),
    action({ kind: "fill", target: { by: "label", role: "", value: "Account Name" }, text: "Line 1\nLine 2" }),
    action({ kind: "select", target: { by: "label", role: "", value: "Type" }, text: "Customer" }),
    action({ kind: "press", target: { by: "none", role: "", value: "" }, text: "Control+s" }),
    action({ kind: "expectVisible", target: { by: "text", role: "", value: "Saved" } }),
    action({ kind: "expectText", target: { by: "placeholder", role: "", value: "Search" }, text: "x" }),
  ]);
  assert.equal(actions.length, 7);
});

test("validateActions rejects unsafe or malformed actions", () => {
  const cases = [
    [[], /no actions/],
    [[action({ kind: "evaluate" })], /kind must be one of/],
    [[action({ target: { by: "role", role: "script", value: "x" } })], /not supported/],
    [[action({ target: { by: "label", role: "button", value: "x" } })], /only allowed when/],
    [[action({ target: { by: "none", role: "", value: "" } })], /needs a target/],
    [[action({ text: "extra" })], /must not have text/],
    [[action({ kind: "select", target: { by: "label", role: "", value: "Type" } })], /needs text/],
    [[action({ kind: "press", target: { by: "none", role: "", value: "" }, text: "Meta+r" })], /key must be one of/],
    [[action({ kind: "navigate", target: { by: "none", role: "", value: "" }, text: "https://evil.test/" })], /relative path/],
    [[action({ kind: "navigate", target: { by: "none", role: "", value: "" }, text: "//evil.test/" })], /relative path/],
    [[action({ kind: "navigate", target: { by: "label", role: "", value: "x" }, text: "/x" })], /must not have a target/],
    [[action({ description: "bad\u0007" })], /control characters/],
    [[{ ...action(), extra: 1 }], /unexpected field/],
    [[action({ stepIndex: 101 })], /integer/],
  ];
  for (const [raw, pattern] of cases) {
    assert.throws(() => schema.validateActions(raw), scriptError(pattern), String(pattern));
  }
});

test("resolveNavigateUrl stays on the configured origin", () => {
  assert.equal(
    schema.resolveNavigateUrl("/main.aspx?pagetype=entitylist", BASE),
    "https://contoso.example.test/main.aspx?pagetype=entitylist",
  );
  assert.throws(() => schema.resolveNavigateUrl("//evil.test/x", BASE), D365ScriptError);
  assert.throws(() => schema.resolveNavigateUrl("/\\evil.test", BASE), D365ScriptError);
});

test("parseGeneratedScript binds the case and limits step references", () => {
  const parsed = schema.parseGeneratedScript(JSON.stringify({ actions: [action({ stepIndex: 2 })], notes: " check " }), caseInput());
  assert.deepEqual(
    { caseId: parsed.caseId, caseTitle: parsed.caseTitle, caseRevision: parsed.caseRevision, notes: parsed.notes },
    { caseId: 7, caseTitle: "Create account", caseRevision: 2, notes: "check" },
  );
  assert.throws(() => schema.parseGeneratedScript("not json", caseInput()), scriptError(/not valid JSON/));
  assert.throws(
    () => schema.parseGeneratedScript(JSON.stringify({ actions: [action({ stepIndex: 3 })], notes: "" }), caseInput()),
    scriptError(/integer from 0 to 2/),
  );
  assert.throws(
    () => schema.parseGeneratedScript(JSON.stringify({ actions: [action()], notes: "", code: "x" }), caseInput()),
    scriptError(/unexpected field/),
  );
});

test("validateScripts enforces the run limit and unique cases", () => {
  assert.equal(schema.validateScripts([script(1), script(2)], 2).length, 2);
  assert.throws(() => schema.validateScripts([script(1), script(2)], 1), scriptError(/At most 1/));
  assert.throws(() => schema.validateScripts([script(1), script(1)], 5), scriptError(/only once/));
  assert.throws(() => schema.validateScripts([], 5), scriptError(/non-empty/));
});

// ---------- requests ----------

test("parseGenerateRequest and parseRunRequest validate bodies", () => {
  assert.equal(parseGenerateRequest({ cases: [caseInput()] }, 5).length, 1);
  assert.throws(() => parseGenerateRequest({ cases: [caseInput()], extra: 1 }, 5), HttpError);
  assert.throws(() => parseGenerateRequest({ cases: [caseInput(1), caseInput(2)] }, 1), HttpError);

  assert.equal(parseRunRequest({ approved: true, scripts: [script(1)] }, 5).length, 1);
  for (const approved of [undefined, false, "true", 1]) {
    assert.throws(
      () => parseRunRequest({ approved, scripts: [script(1)] }, 5),
      (error) => error instanceof HttpError && /reviewed and approved/.test(error.message),
    );
  }
  assert.throws(() => parseRunRequest({ approved: true, scripts: [script(1, [])] }, 5), HttpError);
});

test("assertLoopbackRequest only allows direct loopback requests", () => {
  const request = (host, extra = {}) => new Request("http://localhost/api/d365/run", { headers: { host, ...extra } });
  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "LOCALHOST"]) {
    assert.doesNotThrow(() => assertLoopbackRequest(request(host)), host);
  }
  for (const host of ["example.test", "192.168.1.10:3000", "localhost.evil.test", ""]) {
    assert.throws(() => assertLoopbackRequest(request(host)), HttpError, host);
  }
  assert.throws(() => assertLoopbackRequest(request("localhost:3000", { "x-forwarded-for": "10.0.0.1" })), HttpError);
  assert.throws(
    () => assertLoopbackRequest(request("localhost:3000", { "x-forwarded-for": "127.0.0.1, 10.0.0.1" })),
    HttpError,
  );
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    assert.doesNotThrow(() => assertLoopbackRequest(request("localhost:3000", { "x-forwarded-for": address })), address);
  }
  assert.throws(() => assertLoopbackRequest(request("localhost:3000", { forwarded: "for=10.0.0.1" })), HttpError);
});

// ---------- generation ----------

function fakeSession(replies) {
  const state = { prompts: [], closed: 0 };
  return {
    state,
    open: async () => ({
      ask: async (prompt, responseSchema) => {
        state.prompts.push(prompt);
        assert.equal(responseSchema, schema.D365_GENERATION_SCHEMA);
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        return reply;
      },
      close: async () => {
        state.closed++;
      },
    }),
  };
}

test("generateScripts returns valid scripts and reports failures without placeholders", async () => {
  const fake = fakeSession([
    JSON.stringify({ actions: [action()], notes: "" }),
    JSON.stringify({ actions: [action({ kind: "evaluate" })], notes: "" }),
    undefined,
    new Error("Timeout after 60000ms"),
  ]);
  const result = await generator.generateScripts(
    [caseInput(1), caseInput(2), caseInput(3), caseInput(4)],
    fake.open,
    60_000,
    new AbortController().signal,
  );
  assert.deepEqual(result.scripts.map((item) => item.caseId), [1]);
  assert.deepEqual(result.failures.map((item) => item.caseId), [2, 3, 4]);
  assert.match(result.failures[0].error, /invalid/);
  assert.match(result.failures[1].error, /no script/);
  assert.equal(result.failures[2].error, "Script generation timed out.");
  assert.equal(fake.state.closed, 1);
  assert.match(fake.state.prompts[0], /Test case #1: Create account/);
  assert.match(fake.state.prompts[0], /2\. Action: Click New\n {3}Expected: \(none\)/);
});

test("generateScripts stops on abort and still closes the session", async () => {
  const controller = new AbortController();
  const fake = fakeSession([]);
  const open = async () => {
    const session = await fake.open();
    return {
      ...session,
      ask: async () => {
        controller.abort();
        throw new Error("aborted");
      },
    };
  };
  await assert.rejects(
    generator.generateScripts([caseInput(1), caseInput(2)], open, 1000, controller.signal),
    generator.GenerationAbortedError,
  );
  assert.equal(fake.state.closed, 1);
});

// ---------- runner ----------

function fakeDriver(options = {}) {
  const calls = [];
  return {
    calls,
    start: async () => calls.push("start"),
    signIn: async (baseUrl, origin, timeoutMs) => {
      calls.push(`signIn ${origin} ${timeoutMs}`);
      if (options.signInError) throw new Error(options.signInError);
    },
    perform: async (item, url) => {
      calls.push(`perform ${item.kind} ${url ?? item.target.value}`);
      if (options.onPerform) await options.onPerform(item);
    },
    screenshot: async (file) => {
      calls.push(`screenshot ${path.basename(file)}`);
    },
    stop: async () => calls.push("stop"),
  };
}

function runFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "d365-run-test-"));
  const settings = {
    ...readD365Settings(validEnv()),
    resultsDir: path.join(dir, "results"),
    profileDir: path.join(dir, "profile"),
  };
  return { dir, settings, scriptsRoot: path.join(dir, "tmp") };
}

test("runScripts runs scripts, stops a case at its first failure and deletes the scripts", async () => {
  const { dir, settings, scriptsRoot } = runFixture();
  try {
    const driver = fakeDriver({
      onPerform: async (item) => {
        // The script file must exist while the run is executing.
        assert.equal(readdirSync(path.join(scriptsRoot, SCRIPTS_FOLDER_NAME)).length, 1);
        if (item.target.value === "Broken") throw new Error("locator not found\n    at stack line");
      },
    });
    const events = [];
    const summary = await runScripts({
      settings,
      scripts: [
        script(1, [
          action({ kind: "navigate", target: { by: "none", role: "", value: "" }, text: "/main.aspx" }),
          action(),
        ]),
        script(2, [action({ target: { by: "role", role: "button", value: "Broken" } }), action()]),
      ],
      driver,
      emit: (event) => events.push(event),
      signal: new AbortController().signal,
      scriptsRoot,
    });

    assert.deepEqual(
      { passed: summary.passed, failed: summary.failed, notRun: summary.notRun, deleted: summary.scriptsDeleted },
      { passed: 1, failed: 1, notRun: 0, deleted: true },
    );
    assert.ok(driver.calls.includes("perform navigate https://contoso.example.test/main.aspx"));
    assert.ok(driver.calls.includes("screenshot case-2-failure.png"));
    // Case 2's second action is never attempted after its first action fails.
    assert.equal(driver.calls.filter((call) => call === "perform click Accounts").length, 1);
    assert.equal(driver.calls.at(-1), "stop");
    assert.deepEqual(readdirSync(path.join(scriptsRoot, SCRIPTS_FOLDER_NAME)), []);

    const results = JSON.parse(readFileSync(path.join(summary.resultsDir, "results.json"), "utf8"));
    assert.equal(results.cases[1].outcome, "failed");
    assert.equal(results.cases[1].error, "Action 1 (step 1): locator not found");
    assert.equal(results.cases[1].actions[1].outcome, "notRun");
    assert.equal(results.cases[1].screenshot, "case-2-failure.png");
    assert.equal(JSON.stringify(results).includes('"target":{'), false, "results contain no script targets");

    assert.deepEqual(
      events.filter((event) => event.type !== "status" && event.type !== "action").map((event) => event.type),
      ["case_start", "case_end", "case_start", "case_end", "summary"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runScripts reports a sign-in failure and still deletes the scripts", async () => {
  const { dir, settings, scriptsRoot } = runFixture();
  try {
    const driver = fakeDriver({ signInError: "Timeout 120000ms exceeded." });
    const events = [];
    const summary = await runScripts({
      settings,
      scripts: [script(1)],
      driver,
      emit: (event) => events.push(event),
      signal: new AbortController().signal,
      scriptsRoot,
    });
    assert.equal(summary.notRun, 1);
    assert.equal(summary.scriptsDeleted, true);
    assert.ok(events.some((event) => event.type === "error" && /Timeout 120000ms/.test(event.message)));
    assert.ok(!driver.calls.some((call) => call.startsWith("perform")));
    const results = JSON.parse(readFileSync(path.join(summary.resultsDir, "results.json"), "utf8"));
    assert.match(results.error, /Timeout/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runScripts stops on cancel, skips screenshots and deletes the scripts", async () => {
  const { dir, settings, scriptsRoot } = runFixture();
  try {
    const controller = new AbortController();
    const driver = fakeDriver({
      onPerform: async () => {
        controller.abort();
        throw new Error("Target closed");
      },
    });
    const summary = await runScripts({
      settings,
      scripts: [script(1), script(2)],
      driver,
      emit: () => undefined,
      signal: controller.signal,
      scriptsRoot,
    });
    assert.equal(summary.cancelled, true);
    assert.equal(summary.scriptsDeleted, true);
    assert.deepEqual([summary.failed, summary.notRun], [1, 1]);
    assert.ok(!driver.calls.some((call) => call.startsWith("screenshot")));
    assert.ok(existsSync(path.join(summary.resultsDir, "results.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeError keeps only a short first line", () => {
  assert.equal(summarizeError(new Error("\u001b[31mfailed\u001b[39m\nstack")), "failed");
  assert.equal(summarizeError(new Error("x".repeat(600))).length, 500);
});
