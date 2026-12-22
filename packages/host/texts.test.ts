import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../scripts/fixture";
import { generateTextWith, type TextRequest } from "../agents/textGeneration";
import { startHost } from "./index";

const assets = resolve(import.meta.dir, "../../examples/frontend");
const fake = resolve(import.meta.dir, "../agents/fixtures/fake-cli.ts");
let project: Awaited<ReturnType<typeof fixture>>;
let root: string;
let host: ReturnType<typeof startHost>;
let calls: TextRequest[];
let asked: PromiseWithResolvers<void>;
let mode: string;

beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  calls = [];
  asked = Promise.withResolvers();
  mode = "text";
  host = startHost({
    ...project,
    assets,
    run: async () => {},
    generate(request) {
      calls.push(request);
      const answer = generateTextWith(request, [process.execPath, fake, request.provider, mode]);
      asked.resolve();
      return answer;
    },
  });
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
});
async function api(name: string, ...args: unknown[]) {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  return response.ok ? response.json() : "Error: " + (await response.text());
}
const title = (patch = {}) =>
  api("generateTitle", root, {
    thread: "a",
    provider: "codex",
    message: "make search ignore case",
    ...patch,
  });

test("a title comes back clean from the provider the thread uses, with its small model", async () => {
  expect(await title()).toBe("Case-insensitive search");
  expect(await title({ provider: "claude", previous: "Search" })).toBe("Search casing");
  expect(calls.map(({ provider, model }) => [provider, model])).toEqual([
    ["codex", "gpt-6-luna"],
    ["claude", "claude-haiku-5-5"],
  ]);
  expect(calls[0].prompt).toContain("make search ignore case");
  // No turn, session or message is recorded for the thread.
  expect(await api("turns", root, "a")).toEqual([]);
  const db = new Database(project.database);
  expect(db.query("SELECT * FROM turnEvents").all()).toEqual([]);
  db.close();
});

test("settings pick the provider, the model and the instructions, and a project can override them", async () => {
  await api("preferences", "device", { textProvider: "claude", titleInstructions: "Use\nGerman." });
  await title();
  await api("preferences", "project", { textProvider: "codex", codexTextModel: "gpt-test" }, root);
  await title();
  expect(calls.map(({ provider, model }) => [provider, model])).toEqual([
    ["claude", "claude-haiku-5-5"],
    ["codex", "gpt-test"],
  ]);
  expect(calls[1].prompt).toEndWith("Title instructions from the user:\nUse\nGerman.");
  expect(await api("preferences", "device", { titleInstructions: "a\0b" })).toStartWith("Error:");
});

test("a failing CLI, a second request, a deleted thread and a closing app all end the call", async () => {
  mode = "crash";
  expect(await title()).toBe("Error: Codex: boom");
  expect(await title({ message: " " })).toStartWith("Error:");
  expect(calls).toHaveLength(1);

  mode = "hang";
  asked = Promise.withResolvers();
  const first = title();
  await asked.promise;
  mode = "text";
  expect(await title()).toBe("Case-insensitive search");
  expect(await first).toStartWith("Error:");

  mode = "hang";
  asked = Promise.withResolvers();
  const deleted = title();
  await asked.promise;
  await api("forgetThread", root, "a");
  expect(await deleted).toStartWith("Error:");

  asked = Promise.withResolvers();
  const open = title().catch(() => "closed");
  await asked.promise;
  await host.close();
  await open;
  expect(calls.at(-1)!.signal.aborted).toBeTrue();
});
