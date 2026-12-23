import { expect, test } from "bun:test";
import type { ReadyServer } from "../mcp";
import { callReader, type ToolCall } from "./toolCalls";

const servers = ["probe", "other"].map((name): ReadyServer => ({
  name,
  transport: { type: "http", url: "http://127.0.0.1", headers: [] },
}));
function read(...frames: object[]) {
  const calls: ToolCall[] = [];
  const reader = callReader({ servers, report: () => {}, called: (call) => calls.push(call) });
  frames.forEach(reader);
  return calls;
}
// As the installed CLIs wrote them. scripts/mcp-cli.ts asks them again.
const codex = {
  type: "item.completed",
  item: {
    ...{ id: "item_1", type: "mcp_tool_call", server: "probe", tool: "look" },
    arguments: { text: "hi" },
    result: {
      content: [{ type: "text", text: "hi there" }],
      _meta: { extra: "only for the app" },
      structured_content: { rows: [1, 2] },
    },
    error: null,
    status: "completed",
  },
};
const init = { type: "system", subtype: "init", capabilities: ["mcp_tool_ui_meta_v1"] };
const status = (tools: object[]) => ({
  type: "control_response",
  response: { response: { mcpServers: [{ name: "probe", status: "connected", tools }] } },
});
const use = (name: string) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id: "toolu_1", name, input: { text: "hi" } }] },
});
const used = (more: object = {}) => ({
  type: "user",
  message: {
    content: [{ tool_use_id: "toolu_1", type: "tool_result", content: '{"rows":[1,2]}', ...more }],
  },
  tool_use_result: {
    content: '{"rows":[1,2]}',
    _meta: { extra: "only for the app" },
    structuredContent: { rows: [1, 2] },
  },
});
const result = {
  structuredContent: { rows: [1, 2] },
  _meta: { extra: "only for the app" },
};
const withApp = { name: "a.look", _meta: { ui: { resourceUri: "ui://a" } } };

test("reads a call with everything it gave from either CLI", () => {
  expect(read(codex)).toEqual([
    {
      ...{ step: "item_1", server: "probe", tool: "look", input: { text: "hi" } },
      result: { content: [{ type: "text", text: "hi there" }], ...result },
    },
  ]);
  expect(read(init, status([withApp]), use("mcp__probe__a_look"), used())).toEqual([
    {
      ...{ step: "toolu_1", server: "probe", tool: "a_look", input: { text: "hi" } },
      result: { content: [{ type: "text", text: '{"rows":[1,2]}' }], ...result },
    },
  ]);
});

test("leaves out failed calls, other tools and tools Claude says have no app", () => {
  expect(read({ ...codex, item: { ...codex.item, status: "failed" } })).toEqual([]);
  expect(read({ ...codex, type: "item.started" })).toEqual([]);
  expect(read(use("mcp__probe__look"), used({ is_error: true }))).toEqual([]);
  expect(read(use("Read"), used())).toEqual([]);
  expect(read(init, status([withApp]), use("mcp__probe__plain"), used())).toEqual([]);
  // It says nothing about these, so they may have one.
  expect(read(init, status([withApp]), use("mcp__other__plain"), used())).toHaveLength(1);
  expect(read(status([{ name: "look" }]), use("mcp__probe__look"), used())).toHaveLength(1);
});
