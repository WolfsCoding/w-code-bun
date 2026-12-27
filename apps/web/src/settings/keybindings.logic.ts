// Adapted from T3 Code's KeybindingsSettings.logic.ts. See licenses/t3code.txt.
import {
  commandIds,
  commands,
  normalKey,
  rulesOf,
  type Bindings,
  type Command,
  type Rule,
} from "@w-code/preferences/keymap";
import { numbered, t } from "../i18n";
import { chordKeys, shortcutText } from "../ui/shortcut";
import type { ProjectAction, Project } from "@w-code/contracts";

export type ScriptRow = {
  id?: undefined;
  original?: undefined;
  rule?: Rule;
  unassigned: boolean;
  source: "Project";
  project?: Project;
  action: ProjectAction;
  actions: ProjectAction[];
  title: string;
};

export function scriptRows(actions: ProjectAction[], project?: Project): ScriptRow[] {
  return actions.map((action) => ({
    project,
    actions,
    action,
    title: project ? project.name + " / " + action.name : action.name,
    source: "Project",
    unassigned: !action.shortcut,
    rule: action.shortcut ? { key: action.shortcut, when: action.shortcutWhen } : undefined,
  }));
}

export function groupOf(row: BindingRow | ScriptRow) {
  if (!row.id) return "Project scripts";
  if (["theme", "cycleAppearance", "customCss"].includes(row.id)) return "Appearance";
  if (["browser", "changes"].includes(row.id)) return "Preview & diff";
  return commands[row.id].group;
}

export type BindingRow = {
  id: Command;
  index: number;
  rule?: Rule;
  original?: Rule;
  source: "Default" | "Custom" | "Project";
  unassigned: boolean;
};

export const titleOf = (id: Command) => numbered(commands[id].title);
const sameRule = (a: Rule, b: Rule) => a.key === b.key && a.when === b.when;

// Match intact defaults first. Editing, removing, or unassigning one of several shortcuts
// must leave every other shortcut independently editable and resettable.
export function bindingRows(bindings: Bindings, project?: Bindings): BindingRow[] {
  return commandIds.flatMap((id): BindingRow[] => {
    const rules = rulesOf(bindings, id);
    const defaults = [...commands[id].rules];
    const own = project && Object.hasOwn(project, id);
    if (!rules.length)
      return [
        {
          id,
          index: 0,
          unassigned: true,
          original: defaults[0],
          source: own ? "Project" : defaults.length ? "Custom" : "Default",
        },
      ];
    const originals = new Map<number, Rule>();
    function assign(matches: (rule: Rule, original: Rule) => boolean) {
      rules.forEach((rule, index) => {
        if (originals.has(index)) return;
        const found = defaults.findIndex((original) => matches(rule, original));
        if (found >= 0) originals.set(index, defaults.splice(found, 1)[0]);
      });
    }
    assign(sameRule);
    assign((a, b) => a.key === b.key);
    assign((a, b) => a.when === b.when);
    assign(() => true);
    return rules.map((rule, index) => {
      const original = originals.get(index);
      return {
        id,
        index,
        rule,
        original,
        unassigned: rule.when === "false",
        source: own ? "Project" : original && sameRule(rule, original) ? "Default" : "Custom",
      };
    });
  });
}

export function editBinding(
  bindings: Bindings,
  id: Command,
  index: number | undefined,
  next?: Rule,
): Bindings {
  const rules = [...rulesOf(bindings, id)];
  if (index === undefined) {
    if (next) rules.push(next);
  } else rules.splice(index, 1, ...(next ? [next] : []));
  const distinct = rules.filter((rule, i) => rules.findIndex((other) => sameRule(rule, other)) === i);
  // Changes are ordered by recency for dispatch. Omit a command once it is back at its defaults.
  const { [id]: _, ...rest } = bindings;
  const defaults = commands[id].rules;
  if (distinct.length === defaults.length && distinct.every((rule, i) => sameRule(rule, defaults[i])))
    return rest;
  return { ...rest, [id]: distinct };
}

const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
export function matchesCommand(id: Command, query: string) {
  return fold([id, titleOf(id), commands[id].title].join(" ")).includes(fold(query.trim()));
}
const aliases = new Map([
  ["cmd", "ctrl"],
  ["command", "ctrl"],
  ["meta", "ctrl"],
  ["⌘", "ctrl"],
  ["⌃", "ctrl"],
  ["strg", "ctrl"],
  ["mod", "ctrl"],
  ["control", "ctrl"],
  ["option", "alt"],
  ["⌥", "alt"],
  ["⇧", "shift"],
  ["escape", "esc"],
]);
const token = (text: string) => aliases.get(text) ?? text;

export function filterBindings<R extends BindingRow | ScriptRow>(rows: R[], query: string) {
  const q = fold(query.trim());
  if (!q) return rows;
  const tokens = q
    .replace(/[⌘⌃⌥⇧]/g, " $& ")
    .split(/[+\s]+/)
    .filter(Boolean)
    .map(token);
  if (/^\+|\+\s*\+|[⌘⌃⌥⇧]\s*\+$/.test(q)) tokens.push("+");
  return rows.filter((row) => {
    const { rule, unassigned, source } = row;
    const key = rule?.key ?? "";
    const keys = fold(key).split(" ").flatMap(chordKeys).map(token);
    if (q === "+") return keys.includes("+");
    const state = unassigned ? "Unassigned" : rule?.when ? "" : "Always";
    const group = groupOf(row);
    return (
      (row.id ? matchesCommand(row.id, q) : fold(row.title + " script." + row.action.id).includes(q)) ||
      [
        state,
        t(state),
        source,
        t(source),
        group,
        t(group),
        rule?.when ?? "",
        key,
        shortcutText(key),
      ].some((text) => fold(text).includes(q)) ||
      (tokens.length > 0 && tokens.every((part) => keys.includes(part)))
    );
  });
}

// The selector previews only shortcuts that can still win for some focus context.
export function previewRules(bindings: Bindings, id: Command) {
  const changed = Object.keys(bindings) as Command[];
  const higher = Object.hasOwn(bindings, id) ? changed.slice(changed.indexOf(id) + 1) : changed;
  return rulesOf(bindings, id).filter(
    (rule) =>
      rule.when !== "false" &&
      !higher.some((other) =>
        rulesOf(bindings, other).some(
          (winner) =>
            normalKey(winner.key) === normalKey(rule.key) &&
            (!winner.when || winner.when === "true" || winner.when === rule.when),
        ),
      ),
  );
}
