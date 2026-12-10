import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const fd = require("../.test-build/src/lib/ai/functional-draft.js");
const { AGENT_INSTRUCTIONS } = require("../.test-build/src/lib/ai/agent-instructions.js");

const baseCase = (over = {}) => ({
  title: "Login succeeds",
  preconditions: "User exists",
  steps: ["Open login", "Submit valid credentials"],
  expectedResults: "Dashboard is shown",
  priority: 2,
  storyReference: "US-1",
  ...over,
});
const doc = (cases, answer = "Drafted cases.") => JSON.stringify({ answer, testCases: cases });
const ids = () => {
  let n = 0;
  return () => `id-${++n}`;
};
const rejects = (content) => assert.throws(() => fd.parseFunctionalDraft(content, ids()), fd.FunctionalDraftError);

test("functional draft detection includes requests and excludes ordinary queries", () => {
  for (const message of [
    "Create functional tests for story 12",
    "Please generate test cases for US 5",
    "draft a test case",
    "Design the test cases",
    "write functional test ideas",
  ]) {
    assert.ok(fd.isFunctionalDraftRequest(message), message);
  }
  for (const message of [
    "List my projects",
    "Show test runs for plan 3",
    "What is a test case?",
    "Show pipeline results",
    "Create the following 2 selected test cases in Azure DevOps.",
    "Please add the reviewed test cases to suite 4",
    "Save the drafted test cases for my functional tests",
  ]) {
    assert.ok(!fd.isFunctionalDraftRequest(message), message);
  }
  assert.ok(fd.isFunctionalDraftRequest("Generate test cases for the selected stories"));
});

test("valid drafts normalize fields, assign IDs and deduplicate story references", () => {
  const result = fd.parseFunctionalDraft(
    doc([
      baseCase(),
      baseCase({ preconditions: "  ", storyReference: "US-1" }),
      baseCase({ storyReference: "US-2" }),
      baseCase({ storyReference: "" }),
    ]),
    ids(),
  );
  assert.equal(result.answer, "Drafted cases.");
  assert.deepEqual(result.storyIds, ["US-1", "US-2"]);
  assert.deepEqual(result.cases[0], {
    id: "id-1",
    title: "Login succeeds",
    steps: ["Open login", "Submit valid credentials"],
    expected: "Dashboard is shown",
    preconditions: "User exists",
    priority: 2,
    storyReference: "US-1",
    status: "pending",
  });
  assert.ok(!("preconditions" in result.cases[1]));
  assert.ok(!("expectedResults" in result.cases[0]));
  assert.deepEqual(fd.parseFunctionalDraft(doc([]), ids()).cases, []);
});

test("default draft IDs are UUID v4 values", () => {
  const result = fd.parseFunctionalDraft(doc([baseCase()]));
  assert.match(result.cases[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("draft limits accept their exact maximum values", () => {
  const limits = fd.FUNCTIONAL_LIMITS;
  const result = fd.parseFunctionalDraft(
    doc(
      Array.from({ length: limits.cases }, () =>
        baseCase({
          title: "t".repeat(limits.title),
          preconditions: "p".repeat(limits.preconditions),
          expectedResults: "e".repeat(limits.expectedResults),
          steps: Array.from({ length: limits.steps }, () => "s".repeat(limits.step)),
          storyReference: "r".repeat(limits.storyReference),
        }),
      ),
      "a".repeat(limits.answer),
    ),
    ids(),
  );
  assert.equal(result.cases.length, 30);
});

test("malformed and out-of-bounds drafts are rejected", () => {
  const limits = fd.FUNCTIONAL_LIMITS;
  rejects("not json");
  rejects("[]");
  rejects(JSON.stringify({ answer: "x" }));
  rejects(JSON.stringify({ answer: "x", testCases: [], extra: 1 }));
  rejects(JSON.stringify({ answer: "x", testCases: {} }));
  rejects(doc([], "   "));
  rejects(doc([], "a".repeat(limits.answer + 1)));
  rejects(doc(Array.from({ length: limits.cases + 1 }, () => baseCase())));
  rejects(doc(["oops"]));
  rejects(doc([{ ...baseCase(), extra: true }]));
  const { storyReference: _omit, ...missing } = baseCase();
  rejects(doc([missing]));
  rejects(doc([baseCase({ title: "" })]));
  rejects(doc([baseCase({ title: "t".repeat(limits.title + 1) })]));
  rejects(doc([baseCase({ preconditions: "p".repeat(limits.preconditions + 1) })]));
  rejects(doc([baseCase({ expectedResults: "" })]));
  rejects(doc([baseCase({ expectedResults: "e".repeat(limits.expectedResults + 1) })]));
  rejects(doc([baseCase({ steps: [] })]));
  rejects(doc([baseCase({ steps: "step" })]));
  rejects(doc([baseCase({ steps: Array.from({ length: limits.steps + 1 }, () => "s") })]));
  rejects(doc([baseCase({ steps: ["s".repeat(limits.step + 1)] })]));
  rejects(doc([baseCase({ steps: [1] })]));
  for (const priority of [0, 5, 2.5, "2", null]) rejects(doc([baseCase({ priority })]));
  rejects(doc([baseCase({ storyReference: "r".repeat(limits.storyReference + 1) })]));
  rejects(doc([baseCase({ storyReference: 7 })]));
});

test("strict structured schema requires every property and rejects extras", () => {
  const schema = fd.FUNCTIONAL_RESPONSE_SCHEMA;
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  const item = schema.properties.testCases.items;
  assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
  assert.equal(item.additionalProperties, false);
});

test("agent instructions contain no environment-specific values", () => {
  assert.ok(AGENT_INSTRUCTIONS.length > 0);
  assert.doesNotMatch(AGENT_INSTRUCTIONS, /https?:\/\/|dev\.azure\.com|visualstudio\.com|[0-9a-f]{8}-[0-9a-f]{4}-/i);
});
