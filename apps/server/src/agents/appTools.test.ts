import { expect, test } from "bun:test";
import type { ToolStep } from "@w-code/agents";
import type { IssueProvider } from "@w-code/issues/provider";
import type { McpServerEntry } from "@w-code/mcp";
import { defaults } from "@w-code/preferences";
import type { State, Thread } from "@w-code/contracts";
import { threadEdits } from "../threads/threadEdits";
import { sentMessage } from "@w-code/contracts/sent";
import type { AgentTool, Caller } from "./agentServer";
import { appTools } from "./appTools";

const caller = { thread: "mine", project: "p", root: "/p", access: "auto" } as Caller;
const scope = { repository: "north/orbit" };
const url = (number: number) => `https://github.com/north/orbit/issues/${number}`;
const link = (number: number) => ({ ...scope, number, title: `Issue ${number}`, url: url(number) });

function setup({
  issues,
  servers = [],
  waiting,
}: { issues?: Thread["issues"]; servers?: McpServerEntry[]; waiting?: () => void } = {}) {
  let thread = { id: "mine", issues } as Thread;
  let writes = 0;
  const provider = {
    scope,
    async detail(number: number) {
      if (number > 90) throw Error("Not found");
      return { ...link(number), body: "Long", state: "OPEN" };
    },
  } as unknown as IssueProvider;
  const tools = new Map<string, AgentTool>(
    appTools({
      edits: threadEdits({
        store: {
          read() {
            waiting?.();
            return { threads: waiting ? [] : [thread] } as State;
          },
          write(state) {
            writes++;
            thread = state.threads[0];
          },
          open: () => [],
        },
        unsaved: () => [thread],
        reload() {},
        delivered() {},
      }),
      issues: async () => provider,
      servers: () => servers,
      preferences: () => ({ ...defaults, branchPrefix: "team/", onePasswordAccount: "private" }),
    }).map((tool) => [tool.name, tool]),
  );
  return {
    linked: () => thread.issues?.map((item) => item.number),
    issues: () => thread.issues,
    writes: () => writes,
    call: (name: string, args: object = {}, signal = new AbortController().signal): Promise<any> =>
      tools.get(name)!.run(args as never, caller, signal),
  };
}

test("aborting issue link changes during persistence leaves the original links intact", async () => {
  for (const [name, issue] of [
    ["link_issues", "2"],
    ["unlink_issues", "1"],
  ]) {
    const waiting = Promise.withResolvers<void>();
    const { call, linked, writes } = setup({ issues: [link(1)], waiting: waiting.resolve });
    const stop = new AbortController();
    const pending = call(name, { issues: [issue] }, stop.signal);
    await waiting.promise;
    const reason = Error("Cancelled " + name);
    stop.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(linked()).toEqual([1]);
    expect(writes()).toBe(0);
  }
});

test("issues are linked once, by number or address, and only those of the repository", async () => {
  const { call, linked, issues, writes } = setup({ issues: [link(1)] });
  const other = "https://github.com/north/comet/issues/3";
  const wanted = ["1", "#2", url(3), "3", other, "99", "soon"];
  const result = await call("link_issues", { issues: wanted });
  expect(result.failed.map((item: { issue: string }) => item.issue)).toEqual([other, "99", "soon"]);
  expect(linked()).toEqual([1, 2, 3]);
  expect(issues()![1]).toEqual(link(2));
  await call("link_issues", { issues: ["2"] });
  expect(writes()).toBe(1);
});

test("unlinking takes only the named issues off", async () => {
  const { call, linked } = setup({ issues: [link(1), link(2), link(12)] });
  expect(await call("unlink_issues", { issues: ["#2", url(1), "7"] })).toEqual({
    unlinked: [url(1), url(2)],
  });
  expect(linked()).toEqual([12]);
});

test("servers are listed without anything that can hold a secret", async () => {
  const entry = { id: "1", enabled: true, signedIn: false, statuses: [] };
  const value = [{ name: "KEY", value: "s3cret" }];
  const servers: McpServerEntry[] = [
    {
      ...entry,
      name: "notes",
      transport: { type: "stdio", command: "notes", args: ["--key=s3cret"], env: value },
    },
    {
      ...entry,
      name: "tracker",
      project: "p",
      transport: { type: "http", url: "https://t.example/s3cret/mcp?k=s3cret", headers: value },
    },
    { ...entry, name: "elsewhere", project: "q", transport: { type: "http", url: "", headers: [] } },
  ];
  const result = await setup({ servers }).call("read_mcp_servers");
  expect(JSON.stringify(result)).not.toContain("s3cret");
  expect(result.servers).toMatchObject([
    { name: "notes", command: "notes", variables: ["KEY"] },
    { name: "tracker", onlyThisProject: true, address: "https://t.example", headers: ["KEY"] },
  ]);
});

test("settings show the project's values and nothing personal", async () => {
  const settings = await setup().call("read_settings");
  expect(settings).toMatchObject({ branchPrefix: "team/", defaultAccess: "full-access" });
  expect(settings).not.toHaveProperty("onePasswordAccount");
  expect(settings).not.toHaveProperty("bindings");
});

test("what is sent to the user is found again in the finished call", async () => {
  const message = "## Draft\n\n```ts\nconst a = 1;\n```";
  const output = JSON.stringify(await setup().call("send_to_user", { message }), null, 1);
  const step: ToolStep = { id: "1", name: "mcp__w-code__send_to_user", status: "completed", output };
  expect(sentMessage(step)).toBe(message);
  expect(sentMessage({ ...step, name: "send_to_user" })).toBe(message);
  for (const other of [
    { name: "read_file" },
    { status: "failed" as const },
    { agent: "helper" },
    { output: "The user declined this." },
    { output: '{"sentMessage":1}' },
  ])
    expect(sentMessage({ ...step, ...other })).toBeUndefined();
});
