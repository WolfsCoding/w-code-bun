import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preferenceStore } from "./preferences";
import { keybindingsFile } from "./keybindings";

test("desktop opens only the profile file and synchronizes valid edits both ways", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wcb-keys-"));
  const file = join(dir, "keybindings.json");
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, (root) => root);
  prefs.update("device", { bindings: { cut: "Alt+X" } });
  const changes: (() => void)[] = [];
  const mirror = keybindingsFile(join(dir, "state.sqlite"), prefs, () => changes.shift()?.());
  const change = (text: string) =>
    new Promise<void>((resolve) => {
      changes.push(resolve);
      writeFileSync(file, text);
    });
  try {
    await mirror.open({
      editors: () => [{ id: "editor", label: "Editor" }],
      open: async (id, path) => {
        expect(id).toBe("editor");
        expect(path).toBe(file);
      },
      openDefault: () => false,
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ cut: "Alt+X" });
    await change('{"cut":"Alt+V"}');
    expect(prefs.read().device.bindings).toEqual({ cut: "Alt+V" });
    await change('{"unknown":"Ctrl+P"}');
    expect(mirror.problem).toBeTruthy();
    expect(() => prefs.update("device", { bindings: {} }, undefined, mirror.write)).toThrow();
    expect(prefs.read().device.bindings).toEqual({ cut: "Alt+V" });
    await change("{}");
    expect(mirror.problem).toBeUndefined();
    prefs.update("device", { bindings: { paste: "Ctrl+F3" } }, undefined, mirror.write);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ paste: "Ctrl+F3" });
  } finally {
    mirror.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 12000);
