import { expect, test } from "bun:test";
import { languages, resolveLanguage } from "../../../packages/preferences/languages";
import { check, readMessages, sourceTexts } from "../../../scripts/i18n";
import { counted, numbered, t } from ".";

test("follows the system language down to its base, and falls back to English", () => {
  expect(resolveLanguage("system", ["de-AT", "en"])).toBe("de");
  expect(resolveLanguage("system", ["pt-PT"])).toBe("pt-BR");
  expect(resolveLanguage("system", ["nl", "FR-ca"])).toBe("fr");
  expect(resolveLanguage("system", ["nl"])).toBe("en");
  expect(resolveLanguage("ja", ["de"])).toBe("ja");
});

test("shows the English text, filled in, when there is no translation", () => {
  expect(t("Copy {name} to {place}", { name: "a", place: "b" })).toBe("Copy a to b");
  expect(t("Keep {other}", { name: "a" })).toBe("Keep {other}");
  expect(counted(1, "{count} file", "{count} files")).toBe("1 file");
  expect(counted(3, "{count} file", "{count} files")).toBe("3 files");
  expect(numbered("Go to thread 3")).toBe("Go to thread 3");
});

test("every translation keeps the placeholders and plural forms of its text", async () => {
  const { texts, problems } = await sourceTexts();
  for (const language of Object.keys(languages))
    if (language !== "en") problems.push(...check(language, await readMessages(language), texts));
  expect(problems).toEqual([]);
});
