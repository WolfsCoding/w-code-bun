import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  statSync,
  watchFile,
  unwatchFile,
} from "node:fs";
import { dirname, join } from "node:path";
import { parseBindings, type Bindings } from "@w-code/preferences/keymap";
import type { Launcher } from "@w-code/launch";
import type { preferenceStore } from "./preferences";

// A profile remains self-contained until the user asks for an editable file.
// Invalid external edits leave the last usable settings intact, including on restart.
export function keybindingsFile(
  database: string,
  preferences: ReturnType<typeof preferenceStore>,
  changed: () => void,
) {
  const root = dirname(database);
  const path = join(root, "keybindings.json");
  let previous: string | undefined;
  let problem: string | undefined;
  let watching = false;
  const current = () => preferences.read().device.bindings ?? {};
  function refresh() {
    const before = problem;
    let updated = false;
    try {
      if (!existsSync(path)) previous = undefined;
      else {
        if (statSync(path).size > 2_000_000) throw Error("keybindings.json exceeds 2 MB.");
        const text = readFileSync(path, "utf8");
        if (text !== previous) {
          const bindings = parseBindings(text);
          if (JSON.stringify(bindings) !== JSON.stringify(current())) {
            preferences.update("device", { bindings });
            updated = true;
          }
          previous = text;
        }
      }
      problem = undefined;
    } catch (error) {
      problem = String(error);
    }
    if (updated || before !== problem) changed();
  }
  function start() {
    if (watching || !existsSync(path)) return;
    watching = true;
    watchFile(path, { interval: 600, persistent: false }, refresh);
    refresh();
  }
  function write(bindings: Bindings) {
    if (!existsSync(path)) return;
    if (problem || readFileSync(path, "utf8") !== previous) {
      throw Error(problem ?? "Keybindings changed on disk. Try again.");
    }
    const next = JSON.stringify(bindings, null, 2) + "\n";
    const temp = path + "." + crypto.randomUUID();
    writeFileSync(temp, next, { flag: "wx" });
    try {
      renameSync(temp, path);
      previous = next;
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }
  return {
    start,
    write,
    close() {
      if (watching) unwatchFile(path, refresh);
    },
    get problem() {
      return problem;
    },
    async open(launcher: Launcher) {
      if (!existsSync(path))
        writeFileSync(path, JSON.stringify(current(), null, 2) + "\n", { flag: "wx" });
      start();
      const preferred = preferences.read().device.openIn;
      const editors = launcher.editors();
      const editor = editors.find(({ id }) => id === preferred) ?? editors[0];
      if (editor) await launcher.open(editor.id, path, root);
      else if (!launcher.openDefault(path)) throw Error("No app could open keybindings.json.");
    },
  };
}
