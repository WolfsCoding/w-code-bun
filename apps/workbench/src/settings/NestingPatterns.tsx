import { useState } from "react";
import { Plus, X } from "@w-code/icons";
import { nestingFiles, nestingRules, nestingText, type NestingRule } from "@w-code/preferences/nesting";
import { t } from "../i18n";
import { TextInput } from "./Controls";

const maxText = 4000;
const focusFirst = (row: HTMLTableRowElement | null) => row?.querySelector("input")?.focus();

export function NestingPatterns({
  title,
  patterns,
  save,
}: {
  title: string;
  patterns: string;
  save: (patterns: string) => void;
}) {
  const rules = nestingRules(patterns);
  // A new row is saved once it has a parent and files.
  const [draft, setDraft] = useState<NestingRule | null>(null);
  const rows = draft ? [...rules, draft] : rules;

  function problem(index: number, next: NestingRule) {
    const isDraft = index === rules.length;
    if (next.parent.includes(":")) return t("A file name cannot have a colon.");
    if (!isDraft && !next.parent) return t("Enter a file name or pattern.");
    if (!isDraft && !next.children.length) return t("Enter at least one file.");
    if (nestingText(rows.with(index, next)).length > maxText)
      return t("The table is full. Shorten or remove a row first.");
  }
  function change(index: number, next: NestingRule) {
    if (index === rules.length) {
      if (!next.parent || !next.children.length) return setDraft(next);
      setDraft(null);
    }
    save(nestingText(rows.with(index, next)));
  }
  function remove(index: number) {
    if (index === rules.length) return setDraft(null);
    save(nestingText(rules.toSpliced(index, 1)));
  }
  return (
    <div className="pref-table">
      <table aria-label={title}>
        <thead>
          <tr>
            <td />
            <th scope="col">{t("Parent file")}</th>
            <th scope="col">{t("Nested files")}</th>
            <td />
          </tr>
        </thead>
        <tbody>
          {rows.map((rule, i) => {
            const name = rule.parent || t("New pattern");
            return (
              <tr key={i} ref={i === rules.length ? focusFirst : undefined}>
                <td>{i + 1}</td>
                <td>
                  <TextInput
                    label={t("Parent file")}
                    placeholder="package.json"
                    value={rule.parent}
                    check={(parent) => problem(i, { ...rule, parent })}
                    save={(parent) => change(i, { ...rule, parent })}
                  />
                </td>
                <td>
                  <TextInput
                    label={t("Files nested under {name}", { name })}
                    placeholder="bun.lock, yarn.lock"
                    value={rule.children.join(", ")}
                    check={(text) => problem(i, { ...rule, children: nestingFiles(text) })}
                    save={(text) => change(i, { ...rule, children: nestingFiles(text) })}
                  />
                </td>
                <td>
                  <button
                    aria-label={t("Remove {name}", { name })}
                    data-tip={t("Remove")}
                    onClick={() => remove(i)}
                  >
                    <X />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
        {!draft && (
          <tfoot>
            <tr>
              <td colSpan={4}>
                <button onClick={() => setDraft({ parent: "", children: [] })}>
                  <Plus />
                  <span>{t("Add pattern")}</span>
                </button>
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
