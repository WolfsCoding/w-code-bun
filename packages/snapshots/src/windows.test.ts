import { expect, test } from "bun:test";
import { SnapShotError, windowsSnapShots, type SnapShotOptions, type startHelper } from "./windows";
import type { SnapShotPreferences } from ".";

const prefs: SnapShotPreferences = {
  snapShots: true,
  snapShotText: true,
  snapShotFlash: true,
  snapShotSound: "off",
  snapShotKey: "Ctrl+F9",
  snapShotRegionKey: "Ctrl+F10",
};

function fixture() {
  const calls: string[] = [];
  let receive!: Parameters<typeof startHelper>[1];
  let lost!: () => void;
  const options: SnapShotOptions = {
    folder: "unused",
    window: () => 10,
    start: (_, onMessage, onLost) => {
      receive = onMessage;
      lost = onLost;
      calls.push("start");
      return { pid: 1, send: ({ action }) => void calls.push(action), stop: () => calls.push("stop") };
    },
    shortcuts: {
      register: (key) => {
        calls.push("+" + key);
        return true;
      },
      unregister: (key) => calls.push("-" + key),
    },
  };
  return {
    calls,
    options,
    lost: () => lost(),
    capture: () =>
      receive({
        type: "captured",
        kind: "png",
        image: "ABC",
        width: 40,
        height: 50,
        app: "App",
        title: "title",
        icon: null,
        root: null,
        truncated: false,
      }),
  };
}

test("pause releases keys, capture wakes readers and shutdown closes only once", async () => {
  const { calls, options, capture } = fixture();
  const host = windowsSnapShots(options);
  host.configure(prefs);
  host.pause(true);
  await host.next(0);
  expect(calls.filter((c) => c === "start")).toHaveLength(1);
  expect(calls.filter((c) => c === "+Ctrl+F9")).toHaveLength(2);
  const reader = host.next(1);
  capture();
  expect((await reader).taken[0].image).toBe("data:image/png;base64,ABC");
  expect(calls.at(-1)).toBe("activate");
  const pending = host.next(2);
  host.close();
  host.close();
  host.configure(prefs);
  capture();
  expect((await pending).taken).toEqual([]);
  expect(calls.slice(-3)).toEqual(["-Ctrl+F10", "-Ctrl+F9", "stop"]);
  expect(calls.filter((c) => c === "stop")).toHaveLength(1);
});

test("partial registration and helper loss release the keys and allow a fresh start", async () => {
  const { calls, options, lost } = fixture();
  const register = options.shortcuts.register;
  options.shortcuts.register = (key, run) => {
    if (key === "Ctrl+F10") throw Error("registration failed");
    return register(key, run);
  };
  const host = windowsSnapShots(options);
  expect(() => host.configure(prefs)).toThrow(SnapShotError);
  expect(calls.slice(-2)).toEqual(["-Ctrl+F9", "stop"]);
  options.shortcuts.register = register;
  host.configure(prefs);
  const pending = host.next(1);
  lost();
  expect((await pending).problem).toContain("stopped working");
  expect(calls.slice(-3)).toEqual(["-Ctrl+F10", "-Ctrl+F9", "stop"]);
  host.close();
});
