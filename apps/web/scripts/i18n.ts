// Lists the texts the interface can show and what each translation lacks. Run it after adding or
// changing a text: `bun apps/web/scripts/i18n.ts` reports, and `--prune` also drops texts no
// longer used.
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { providerIds } from "@w-code/agents/providers";
import { services } from "@w-code/forges/services";
import { commands, conditions } from "@w-code/preferences/keymap";
import { languages } from "@w-code/preferences/languages";
import { rowItems, rowLineNames } from "@w-code/preferences/rowLayout";
import { snoozeDays } from "@w-code/preferences/snooze";
import { roleGroups } from "@w-code/themes";
import { permissionOptions } from "../src/chat/permissions";
import type { Messages } from "../src/i18n";
import { allFields, groups, pages, searchItems, sections } from "../src/settings/catalog";
import { examples, hints } from "../src/tasks/examples";
import { deliveryLabels, outcomes } from "../src/tasks/model";

const root = join(import.meta.dir, "../../..");
const folder = join(root, "apps/web/src/i18n/translations");
const translated = Object.keys(languages).filter((id) => id !== "en");

/** Texts the interface shows with `t(item.title)`, from the tables that hold them. */
function tableTexts() {
  const fields = allFields.flatMap((field) => [
    field.title,
    field.description,
    ...(field.resetLabel ? [field.resetLabel] : []),
    ...("options" in field ? Object.values(field.options) : []),
    ...("zero" in field && field.zero ? [field.zero] : []),
    ...(field.kind === "number" ? [field.unit] : []),
    ...(field.kind === "prose" || (field.kind === "text" && !field.placeholder.startsWith("~"))
      ? [field.placeholder]
      : []),
  ]);
  const tables = {
    "settings/catalog.ts": [
      ...fields,
      ...Object.keys(sections),
      ...groups.map(({ label }) => label),
      ...Object.values(pages).flatMap((page) => page.map(({ title }) => title)),
      ...searchItems.flatMap(({ title, texts = [] }) => [title, ...texts]),
    ],
    "preferences/keymap.ts": [
      ...Object.values(commands).flatMap(({ title, group }) => [title, group]),
      ...Object.values(conditions),
    ],
    "chat/permissions.ts": providerIds.flatMap((provider) =>
      permissionOptions(provider).flatMap(({ label, description }) => [label, description]),
    ),
    "themes/index.ts": roleGroups.flatMap(({ title, fields }) => [
      title,
      ...fields.map(({ label }) => label),
    ]),
    "tasks/examples.ts": [
      ...examples.flatMap(({ title, prompt, badge }) => [title, prompt, badge]),
      ...hints.flatMap(({ title, description }) => [title, description]),
    ],
    "tasks/model.ts": [...Object.values(outcomes), ...Object.values(deliveryLabels)],
    "forges/services.ts": Object.values(services).map(({ offers }) => offers),
    "preferences/rowLayout.ts": [...Object.values(rowItems), ...Object.values(rowLineNames)],
    "preferences/snooze.ts": [
      ...snoozeDays.map((day) => day[0].toUpperCase() + day.slice(1)),
      "Later today",
      "This evening",
      "Next week",
    ],
  };
  const names = new Set<string>(["Git", "GitHub", "Codex", "Claude Code", ...Object.values(languages)]);
  return Object.entries(tables).flatMap(([at, texts]) =>
    texts
      .filter((text) => !names.has(text))
      .map((text) => [text.replace(/ \d+$/, " {n}"), { at }] as const),
  );
}
// The sentences these files return or throw are shown with `t(problem.message)`.
const messageFiles = [
  "apps/web/src/settings/notifications.ts",
  "packages/diagnostics/src/index.ts",
  "apps/server/src/tasks/tasks.ts",
  "packages/mcp/src/index.ts",
  "packages/tasks/src/index.ts",
  "packages/themes/src/files.ts",
  "packages/themes/src/openVsx.ts",
];

/** Every text by its key, with where it was found. A counted text also names its singular. */
export async function sourceTexts() {
  const texts = new Map<string, { at: string; one?: string }>(tableTexts());
  const problems: string[] = [];
  for (const path of messageFiles) {
    const file = ts.createSourceFile(
      path,
      await Bun.file(join(root, path)).text(),
      ts.ScriptTarget.Latest,
    );
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node) && /^[A-Z].* .*\.$/.test(node.text))
        texts.set(node.text, { at: path });
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  for (const path of new Bun.Glob("apps/web/src/**/*.{ts,tsx}").scanSync(root)) {
    if (/\.test\.|[\\/](test|i18n)[\\/]/.test(path)) continue;
    const text = await Bun.file(join(root, path)).text();
    if (!/\b(t|counted|rich)\(/.test(text)) continue;
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const literal = (node?: ts.Expression) =>
      node && ts.isStringLiteralLike(node) ? node.text : undefined;
    const visit = (node: ts.Node) => {
      ts.forEachChild(node, visit);
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
      const { text: name } = node.expression;
      const at = `${relative(root, join(root, path))}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      if (name === "counted") {
        const [one, other] = node.arguments.slice(1).map(literal);
        if (one === undefined || other === undefined)
          problems.push(`${at} counted() needs two literal texts`);
        else texts.set(other, { at, one });
      } else if (name === "t" || name === "rich") {
        const key = literal(node.arguments[0]);
        // t(title) shows a text of a table, which tableTexts lists.
        if (key !== undefined) texts.set(key, { at });
        else if (node.arguments[0] && ts.isTemplateExpression(node.arguments[0]))
          problems.push(`${at} ${name}() cannot translate a template. Use {placeholders}.`);
      }
    };
    visit(file);
  }
  return { texts, problems };
}

const names = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)]
    .map(([, name]) => name)
    .sort()
    .join();
/** What is wrong with a translation. Missing texts are not: they show in English. */
export function check(language: string, messages: Messages, texts: Map<string, { one?: string }>) {
  const rules = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  const problems: string[] = [];
  for (const [key, value] of Object.entries(messages)) {
    const source = texts.get(key);
    if (!source) continue;
    if ((typeof value === "object") !== (source.one !== undefined))
      problems.push(`${language}: “${key}” is ${source.one ? "a counted" : "one"} text`);
    for (const [rule, text] of typeof value === "object" ? Object.entries(value) : [["", value]]) {
      if (!text.trim()) problems.push(`${language}: “${key}” is empty`);
      // The singular may leave the number out.
      if (names(text) !== names(key) && !(rule && names(text) === names(source.one ?? "")))
        problems.push(`${language}: “${key}” has other placeholders`);
    }
    if (typeof value === "object")
      for (const rule of rules)
        if (!value[rule]) problems.push(`${language}: “${key}” lacks the form “${rule}”`);
  }
  return problems;
}
export const readMessages = async (language: string): Promise<Messages> =>
  JSON.parse(await Bun.file(join(folder, language + ".json")).text());

if (import.meta.main) {
  const { texts, problems } = await sourceTexts();
  const prune = process.argv.includes("--prune");
  console.log(`${texts.size} texts`);
  const missing = new Set<string>();
  const files = new Set(readdirSync(folder).map((name) => name.replace(/\.json$/, "")));
  for (const language of translated) {
    const messages: Messages = files.has(language) ? await readMessages(language) : {};
    problems.push(...check(language, messages, texts));
    const absent = [...texts.keys()].filter((key) => !(key in messages));
    const unused = Object.keys(messages).filter((key) => !texts.has(key));
    for (const key of absent) missing.add(key);
    console.log(`${language}: ${absent.length} missing, ${unused.length} unused`);
    if (prune && unused.length)
      await Bun.write(
        join(folder, language + ".json"),
        JSON.stringify(
          Object.fromEntries(Object.entries(messages).filter(([key]) => texts.has(key))),
          null,
          2,
        ) + "\n",
      );
  }
  for (const key of missing) console.log(`  ${texts.get(key)!.at}  ${JSON.stringify(key)}`);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
}
