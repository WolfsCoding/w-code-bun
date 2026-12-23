import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export type ConfigLayer = {
  name: { type: string; file?: string; dotCodexFolder?: string };
  disabledReason?: string | null;
};

/**
 * The rules that let commands run without asking, outside the sandbox. `codex exec` can leave rule
 * files out and the app server cannot, so the caller has to ask about them.
 */
export async function allowRules(layers: ConfigLayer[]) {
  const folders = layers.flatMap(({ name, disabledReason }) => {
    if (disabledReason) return [];
    const folder = name.dotCodexFolder ?? (name.file && dirname(name.file));
    return folder ? [join(folder, "rules")] : [];
  });
  const found = new Set<string>();
  for (const folder of new Set(folders)) {
    const files = await readdir(folder).catch(() => []);
    for (const file of files.filter((name) => name.endsWith(".rules")).sort()) {
      const text = (await Bun.file(join(folder, file)).text()).replace(/^\s*#.*$/gm, "");
      // Each piece starts at one rule and ends before the next. Codex allows by default, so only
      // a rule that names another decision is left out.
      for (const rule of text.split(/(?=\b(?:prefix|network)_rule\s*\()/).slice(1))
        if (!/\bdecision\s*=\s*["'](?:prompt|forbidden|deny)["']/.test(rule))
          found.add(rule.replace(/\s+/g, " ").trim());
    }
  }
  return [...found];
}
