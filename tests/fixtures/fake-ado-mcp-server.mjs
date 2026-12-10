// Local stand-in for the Azure DevOps MCP server, used only by offline tests.
// It speaks MCP over stdio and serves canned data; it makes no network calls.
// FAKE_ADO_SCENARIO selects the behaviour: ok (default), write-annotations,
// missing-tool, slow, error, crash-once (needs FAKE_ADO_CRASH_MARKER).
import { existsSync, writeFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const scenario = process.env.FAKE_ADO_SCENARIO ?? "ok";
const readOnly = { readOnlyHint: true, destructiveHint: false };
const emptySchema = { type: "object", properties: {} };

const tools = [
  { name: "core_list_projects", inputSchema: emptySchema, annotations: readOnly },
  {
    name: "testplan",
    inputSchema: emptySchema,
    annotations: scenario === "write-annotations" ? { readOnlyHint: false, destructiveHint: true } : readOnly,
  },
  { name: "wit_work_item", inputSchema: emptySchema, annotations: readOnly },
  { name: "wit_create_work_item", inputSchema: emptySchema, annotations: { readOnlyHint: false } },
].filter((tool) => !(scenario === "missing-tool" && tool.name === "wit_work_item"));

const projects = Array.from({ length: 103 }, (_, index) => ({
  id: `00000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
  name: `Project ${index + 1}`,
  description: index === 0 ? "First sample project" : undefined,
}));

const casePages = {
  undefined: { ids: [101, 102], next: "c2" },
  c2: { ids: [103, 104], next: "c3" },
  c3: { ids: [105], next: undefined },
};

const stepsXml = [
  '<steps id="0" last="4">',
  '<step id="2" type="ActionStep"><parameterizedString isformatted="true">&lt;P&gt;Open the &lt;B&gt;Accounts&lt;/B&gt; page&lt;/P&gt;</parameterizedString>',
  '<parameterizedString isformatted="true">&lt;P&gt;List is shown&lt;/P&gt;</parameterizedString><description/></step>',
  '<compref id="3" ref="555"></compref>',
  '<step id="4" type="ValidateStep"><parameterizedString isformatted="true">Enter @accountName</parameterizedString>',
  '<parameterizedString isformatted="true">Saved</parameterizedString><description/></step>',
  "</steps>",
].join("");

function workItem(id) {
  const steps = id === 104 ? "<steps><unknown/></steps>" : id === 105 ? "" : stepsXml;
  return {
    id,
    rev: 3,
    fields: {
      "System.Id": id,
      "System.WorkItemType": "Test Case",
      "System.Title": `Case ${id}`,
      "System.Rev": 3,
      "Microsoft.VSTS.Common.Priority": 2,
      "Microsoft.VSTS.TCM.Steps": steps,
    },
  };
}

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

function respond(name, args) {
  if (name === "core_list_projects") return text(projects.slice(args.skip, args.skip + args.top));
  if (name === "testplan" && args.action === "list_plans") {
    return args.continuationToken === "p2"
      ? text({ testPlans: [{ id: 3, name: "Plan 3", state: "Active" }] })
      : text({
          testPlans: [
            { id: 1, name: "Plan 1", state: "Active" },
            { id: 2, name: "Plan 2", state: "Active" },
          ],
          continuationToken: "p2",
        });
  }
  if (name === "testplan" && args.action === "list_suites") {
    return text({
      testSuites: [{ id: 10, name: "Root", children: [{ id: 11, name: "Child", children: [{ id: 12, name: "Leaf" }] }] }],
    });
  }
  if (name === "testplan" && args.action === "list_cases") {
    const page = casePages[String(args.continuationToken)];
    return text({
      testCases: page.ids.map((id) => ({ workItem: { id, name: `Case ${id}` } })),
      ...(page.next ? { continuationToken: page.next } : {}),
    });
  }
  if (name === "wit_work_item" && args.action === "get_batch") return text(args.ids.map(workItem));
  return { isError: true, content: [{ type: "text", text: `Unsupported call ${name}` }] };
}

const server = new Server({ name: "fake-ado", version: "0.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  if (scenario === "slow") await new Promise(() => undefined);
  if (scenario === "error") {
    return { isError: true, content: [{ type: "text", text: `Error: TF401019 access denied\n${"x".repeat(500)}` }] };
  }
  if (scenario === "crash-once") {
    const marker = process.env.FAKE_ADO_CRASH_MARKER;
    if (marker && !existsSync(marker)) {
      writeFileSync(marker, "crashed");
      process.exit(1);
    }
  }
  if (name === "testplan" && args.project === "Bad JSON") return { content: [{ type: "text", text: "not json" }] };
  return respond(name, args);
});

await server.connect(new StdioServerTransport());
