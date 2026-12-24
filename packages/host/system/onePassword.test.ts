import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeOp } from "../../../scripts/fixtures/opFixture";
import { mcpStore } from "../mcp/mcp";
import { onePassword } from "./onePassword";

let dir: string;
let op: Awaited<ReturnType<typeof fakeOp>>;
let account = "";
let vault: ReturnType<typeof onePassword>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wcb-test-op-"));
  op = await fakeOp(dir, {
    "op://Work/npm/token": "npm_from-1password",
    "op://Work/My item/section/key?attribute=otp": "123456",
    "op://Work/empty/field": "",
  });
  account = "";
  vault = onePassword(() => account, op.command);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a reference is read with op, and anything else stays as it is", async () => {
  expect(await vault.reveal("correct horse op://")).toBe("correct horse op://");
  expect(op.calls()).toEqual([]);
  expect(await vault.reveal(" op://Work/npm/token\n")).toBe("npm_from-1password");
  expect(await vault.reveal("Bearer op://Work/npm/token")).toBe("Bearer npm_from-1password");
  expect(await vault.reveal("op://Work/My item/section/key?attribute=otp")).toBe("123456");
  expect(op.calls()).toEqual([
    ["--cache=false", "read", "--no-newline", "op://Work/npm/token"],
    ["--cache=false", "read", "--no-newline", "op://Work/My item/section/key?attribute=otp"],
  ]);
});

test("a value is read again when asked, for another account and after a failure", async () => {
  const path = "op://Work/npm/token";
  await Promise.all([vault.reveal(path), vault.reveal(path)]);
  expect(op.calls()).toHaveLength(1);
  await vault.reveal(path, true);
  expect(op.calls()).toHaveLength(2);
  account = "my.1password.com";
  await vault.reveal(path);
  expect(op.calls()[2]).toContain("--account=my.1password.com");
  for (const _ of [1, 2]) await expect(vault.reveal("op://Work/gone/field")).rejects.toThrow("gone");
  expect(op.calls()).toHaveLength(5);
});

test("a failure says what to do and never runs op with something else", async () => {
  await expect(vault.reveal("op://Work/gone/field")).rejects.toThrow(
    'could not read op://Work/gone/field. "gone" isn\'t an item in the "Work" vault.',
  );
  await expect(vault.reveal("op://Work/empty/field")).rejects.toThrow("is empty in 1Password");
  const ran = op.calls().length;
  for (const wrong of ["op://Work/npm", "op://Work/npm/token\n--help", "op://Work/a&b/c", "OP://a/b/c"])
    await expect(vault.reveal(wrong)).rejects.toThrow("Use a 1Password reference like");
  expect(op.calls()).toHaveLength(ran);
  await expect(onePassword(() => "", ["wcb-no-such-op"]).reveal("op://a/b/c")).rejects.toThrow(
    "Install the 1Password CLI",
  );
});

test("an MCP server gets the value, while only the reference is saved", async () => {
  const db = new Database(":memory:");
  const saved = new Map<string, string>();
  const store = mcpStore(
    db,
    (key) => ({
      get: async () => saved.get(key) ?? null,
      set: async (value) => void saved.set(key, value),
      delete: async () => void saved.delete(key),
    }),
    () => true,
    vault,
  );
  const server = {
    name: "tracker",
    transport: {
      type: "http" as const,
      url: "https://tracker.example/mcp",
      headers: [
        { name: "Authorization", set: "Bearer op://Work/npm/token" },
        { name: "X-Key", value: "op://Work/npm/token" },
      ],
    },
  };
  const [{ id }] = await store.save(server);
  expect((await store.forTurn("a", "claude", {}))?.servers[0].transport).toMatchObject({
    headers: [
      { name: "Authorization", value: "Bearer npm_from-1password", sensitive: true },
      { name: "X-Key", value: "npm_from-1password", sensitive: true },
    ],
  });
  expect([...saved.values()]).toEqual(["Bearer op://Work/npm/token"]);
  expect(JSON.stringify(db.query("SELECT * FROM mcpServers").all())).not.toContain("npm_from");
  // Saving it again picks up a value that changed in 1Password.
  await store.forTurn("a", "claude", {});
  expect(op.calls()).toHaveLength(1);
  await store.save({ ...server, id });
  await store.forTurn("a", "claude", {});
  expect(op.calls()).toHaveLength(2);
  // A server whose value cannot be read is left out, and Settings says why.
  await store.save({
    ...server,
    id,
    transport: { ...server.transport, headers: [{ name: "X-Key", value: "op://Work/gone/field" }] },
  });
  expect(await store.forTurn("a", "claude", {})).toBeUndefined();
  expect(store.entries()[0].statuses).toMatchObject([
    { state: "failed", error: expect.stringContaining("could not read op://Work/gone/field") },
  ]);
  store.close();
  db.close();
});
