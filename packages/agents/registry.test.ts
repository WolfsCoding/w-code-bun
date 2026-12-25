import { expect, test } from "bun:test";
import { insidePath, readRegistry, searchRegistry } from "./registry";

const archive = "https://example.com/one.zip";
const agent = (more: object) => ({
  ...{ id: "one", name: "One", version: "1.0.0", description: "An agent" },
  ...{ distribution: { binary: { "windows-x86_64": { archive, cmd: "./one.exe" } } } },
  ...more,
});
const binary = (more: object) =>
  agent({ distribution: { binary: { "windows-x86_64": { archive, cmd: "./one.exe", ...more } } } });
const read = (...agents: unknown[]) => readRegistry({ agents }, "win32", "x64");

test("lists the agents this computer can run, and none W Code runs itself", () => {
  const npx = { package: "@scope/two@1.2.3", args: ["--acp"], env: { QUIET: "1" } };
  const listed = read(
    binary({
      archive: "https://example.com/one.tar.gz?token=1",
      cmd: ".\\dist\\one.cmd",
      args: ["acp"],
    }),
    agent({ id: "two", distribution: { npx } }),
    agent({ id: "mac-only", distribution: { binary: { "darwin-aarch64": { archive, cmd: "one" } } } }),
    agent({ id: "python", distribution: { uvx: { package: "python@1.0.0" } } }),
    agent({ id: "codex-acp" }),
  );
  expect(listed.map(({ download }) => download)).toEqual([
    {
      ...{ type: "archive", url: "https://example.com/one.tar.gz?token=1", format: "tar" },
      ...{ program: "dist/one.cmd", args: ["acp"], env: {} },
    },
    { type: "npm", name: "@scope/two", version: "1.2.3", args: ["--acp"], env: { QUIET: "1" } },
  ]);
  const [emulated] = readRegistry({ agents: [agent({})] }, "win32", "arm64");
  expect(emulated.download).toMatchObject({ url: archive });
  expect(readRegistry({ agents: [agent({})] }, "linux", "x64")).toEqual([]);
});

test("leaves out an entry that could reach further than its folder or HTTPS", () => {
  const bad = [
    null,
    agent({ id: "../one" }),
    agent({ version: "1/../.." }),
    agent({ name: "" }),
    binary({ archive: "http://example.com/one.zip" }),
    binary({ archive: "https://user:pass@example.com/one.zip" }),
    binary({ cmd: "../one.exe" }),
    binary({ cmd: "C:\\one.exe" }),
    binary({ cmd: "/bin/one" }),
    binary({ sha256: "short" }),
    binary({ args: ["acp & calc"] }),
    binary({ env: { "A=B": "1" } }),
    agent({ distribution: { npx: { package: "one@latest" } } }),
    agent({ distribution: { npx: { package: "--registry=http://example.com" } } }),
  ];
  expect(read(...bad, agent({ icon: "javascript:alert(1)", website: "http://example.com" }))).toEqual([
    {
      ...{ id: "one", name: "One", version: "1.0.0", description: "An agent" },
      download: { type: "archive", url: archive, format: "zip", program: "one.exe", args: [], env: {} },
    },
  ]);
  expect(() => readRegistry({ error: "no" })).toThrow("something else");
  expect(insidePath("a/./b")).toBeUndefined();
});

test("finds agents by every word, by name before description", () => {
  const all = [
    { id: "crow", name: "Crow", description: "Works with goose" },
    { id: "goose", name: "Goose", description: "An open agent" },
  ];
  const ids = (query: string) => searchRegistry(all, query).map(({ id }) => id);
  expect(ids("GOOSE")).toEqual(["goose", "crow"]);
  expect(ids("goose open")).toEqual(["goose"]);
  expect(ids(" ")).toEqual(["crow", "goose"]);
  expect(ids("heron")).toEqual([]);
});
