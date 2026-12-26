import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeStep, codexStep, type ToolStep } from "@w-code/agents/activity";
import type { RunAccess } from "@w-code/agents/access";
import { frameOf } from "@w-code/contracts/frame";
import { frameStore } from "./frames";
import { htmlRender } from "./htmlRender";

const folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-frames-")));
afterAll(() => rm(folder, { recursive: true, force: true }));
const root = join(folder, "project");
await mkdir(join(root, "out"), { recursive: true });
const png = Buffer.from("89504e470d0a1a0a00", "hex");
await Bun.write(join(root, "out/a (1).png"), png);
await Bun.write(join(root, "logo.png"), png);
await Bun.write(join(folder, "outside.png"), png);
await Bun.write(join(root, "key.png"), "PRIVATE KEY");
await Bun.write(join(root, "out/page.html"), `<!doctype html><img src="a (1).png">`);
await Bun.write(join(root, "out/env.html"), "TOKEN=1");
await Bun.write(join(folder, "outside.html"), "<html>Outside</html>");

const frames = frameStore(new Database(":memory:"));
const tool = htmlRender(frames);
const show = (
  args: Omit<Parameters<typeof tool.run>[0], "title">,
  access: RunAccess = "approval-required",
) => tool.run({ title: "Page", ...args }, { thread: "one", root, access });
const page = async (...args: Parameters<typeof show>) => {
  const { frame } = await show(...args);
  return frames.serve(frame.id, "http://127.0.0.1:1").text();
};
const data = "data:image/png;base64," + png.toString("base64");

test("puts local images into a page and leaves other addresses alone", async () => {
  const html = await page({
    html: `<img src="logo.png"><i style='background:url(out/../logo.png)'></i><script>x.src = "logo.png"; y.src = \`\${p}.png\`</script><img src="https://example.com/a.png">`,
  });
  expect(html.split(data)).toHaveLength(4);
  expect(html).toContain('<img src="https://example.com/a.png">');
  expect(html).toContain("${p}.png");
  // Relative to the file it was read from.
  expect(await page({ path: "out/page.html" })).toContain(`<img src="${data}">`);
  const windows = JSON.stringify(join(folder, "outside.png"));
  expect(await page({ html: `<script>x.src = ${windows}</script>` }, "full-access")).toContain(data);
});

test("reads only pages and images, and only in the project without Full access", async () => {
  expect(show({ html: '<img src="key.png">' }, "full-access")).rejects.toThrow("key.png");
  expect(show({ html: '<img src="../outside.png">' })).rejects.toThrow("could not be read");
  expect(show({ path: "../outside.html" })).rejects.toThrow("Full access");
  expect(show({ path: "out/env.html" }, "full-access")).rejects.toThrow("is not a page");
  expect(show({ path: "//server/share/a.html" }, "full-access")).rejects.toThrow("Network paths");
  expect(show({ path: "gone.html" })).rejects.toThrow("does not exist");
  expect(show({})).rejects.toThrow("either html or path");
  expect(show({ html: "<p>", path: "out/page.html" })).rejects.toThrow("either html or path");
  expect(await page({ path: "../outside.html" }, "full-access")).toContain("Outside");
});

test("serves a page without the rights of the workbench", async () => {
  const { frame } = await show({ html: "<p>Hi" });
  const response = frames.serve(frame.id, "http://127.0.0.1:1");
  const policy = response.headers.get("content-security-policy")!;
  expect(policy).toStartWith("sandbox allow-scripts allow-forms; default-src 'none';");
  expect(policy).not.toMatch(/allow-same-origin|allow-top|allow-popups|'self'|http:(?!\/\/127)/);
  expect(frames.serve("gone", "http://127.0.0.1:1").status).toBe(404);
});

test("keeps the page of a deleted thread while a fork shows it", async () => {
  const [kept, dropped] = [(await show({ html: "a" })).frame, (await show({ html: "b" })).frame];
  frames.forget("one", [{ messages: [{ steps: [{ output: JSON.stringify({ frame: kept }) }] }] }]);
  expect(frames.serve(kept.id, "").status).toBe(200);
  expect(frames.serve(dropped.id, "").status).toBe(404);
});

test("finds a page in what either CLI reports, and nothing in other output", async () => {
  const { frame } = await show({ html: "a", height: 5000 });
  const text = JSON.stringify({ frame });
  const content = [{ type: "text", text }];
  const shown = { ...frame, height: 2000 };
  expect(
    frameOf(
      codexStep({ id: "1", type: "mcp_tool_call", tool: "html_render", result: { content } }, true)!,
    ),
  ).toEqual(shown);
  const tools = new Map<string, ToolStep>();
  const use = { type: "tool_use", id: "2", name: "mcp__w-code__html_render", input: {} };
  const started = claudeStep(use, tools)!;
  expect(frameOf(started)).toBe(undefined);
  expect(frameOf(claudeStep({ type: "tool_result", tool_use_id: "2", content }, tools)!)).toEqual(shown);
  const step = (output: unknown, name = "html_render"): ToolStep => ({
    ...{ id: "3", name, status: "completed" },
    output: typeof output === "string" ? output : JSON.stringify(output),
  });
  expect(frameOf(step({ frame }, "read_file"))).toBe(undefined);
  for (const bad of [
    "not JSON",
    "null",
    { frame: null },
    { frame: { ...frame, id: "../../api/init" } },
    { frame: { ...frame, title: 1 } },
    { frame: { ...frame, height: "9" } },
  ])
    expect(frameOf(step(bad))).toBe(undefined);
});
