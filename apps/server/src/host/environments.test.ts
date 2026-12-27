import { test, expect } from "bun:test";
import type { Machine, MachinePreferences } from "@w-code/remote/types";
import { routing, linkedThread } from "./environments";

function setup() {
  const local: MachinePreferences & { balance?: boolean } = {};
  const machine: Machine = {
    id: "lab",
    label: "Lab",
    kind: "direct",
    target: "http://lab",
    connected: true,
  };
  const calls: string[] = [];
  const routes = routing({
    machines: () => [machine],
    projects: () => [{ root: "/here", name: "Orbit", id: "one" }],
    origin: async () => "git@example.com:org/orbit.git",
    local: () => local,
    async ask(id, method, args) {
      calls.push(method);
      expect(id).toBe("lab");
      if (method === "sharedProject") {
        expect(args).toEqual(["example.com/org/orbit"]);
        return { id: "two", root: "/there", capacity: 1 };
      }
      expect(args[0]).toBe("/there");
      return 123;
    },
  });
  return { routes, local, machine, calls };
}
test("a manual-only or disabled machine never receives a balanced draft", async () => {
  const { routes, local, machine, calls } = setup();
  expect(await routes.balanceProject("one")).toBeNull();
  local.balance = true;
  machine.weight = 0;
  expect(await routes.balanceProject("one")).toBeNull();
  local.weight = 0;
  machine.weight = 100;
  machine.disabled = true;
  expect(await routes.balanceProject("one")).toBeNull();
  expect(calls).toEqual([]);
  machine.disabled = false;
  expect(await routes.balanceProject("one")).toEqual({ id: "lab", project: "two" });
  expect(await routes.sharedProject("example.com/other/orbit")).toBeNull();
});
test("sharing requires trust on both ends and only forwards the permitted PR methods", async () => {
  const { routes, local, machine, calls } = setup();
  machine.pulls = "read-write";
  const request = (method: string) => routes.sharedPull("/here", method, []);
  await expect(request("pull")).rejects.toThrow("off");
  local.pulls = "read";
  await expect(request("pullAction")).rejects.toThrow("off");
  machine.pulls = "off";
  await expect(request("pull")).rejects.toThrow("No trusted");
  expect(calls).toEqual([]);
  machine.pulls = "read";
  expect(await request("pull")).toBe(123);
  local.pulls = "read-write";
  await expect(request("pullAction")).rejects.toThrow("No trusted");
  machine.pulls = "read-write";
  expect(await request("pullAction")).toBe(123);
  await expect(request("run")).rejects.toThrow("off");
  expect(calls).toEqual(["sharedProject", "pull", "sharedProject", "pullAction"]);
});
test("read-only pairings cannot submit turns even with a full link", async () => {
  const device = { id: "id", name: "machine", kind: "machine" as const, created: 0, seen: 0 };
  const commands = () => ({}) as ReturnType<typeof import("../threads/threadCommands").threadCommands>;
  await expect(
    linkedThread(
      { action: "start", access: "full", project: "one", message: "run" },
      { ...device, scopes: ["threads"] },
      [],
      commands,
    ),
  ).rejects.toThrow("cannot run");
  await expect(
    linkedThread({ action: "send", access: "read", thread: "t", message: "run" }, device, [], commands),
  ).rejects.toThrow("cannot run");
});
