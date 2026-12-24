import { Fragment, createElement, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { resolveLanguage, type Language } from "../../../packages/preferences/languages";

type Forms = Partial<Record<Intl.LDMLPluralRule, string>>;
/** Translations by their English text. A counted text has one form per plural rule. */
export type Messages = Record<string, string | Forms>;
type Values = Record<string, string | number>;

let active: { language: Language; messages: Messages; chosen: boolean } = {
  language: "en",
  messages: {},
  chosen: false,
};
const listeners = new Set<() => void>();
const placeholder = /\{(\w+)\}/g;
const fill = (text: string, values: Values) =>
  text.replace(placeholder, (whole, name) => (name in values ? String(values[name]) : whole));

/**
 * The text in the chosen language. The English text is the key, so a missing translation shows
 * it. Call it while rendering. A constant made when the app loads would keep its first language.
 */
export function t(text: string, values: Values = {}) {
  const found = active.messages[text];
  return fill(typeof found === "string" ? found : text, values);
}
/** `t` for a title that can end in a number: "Go to thread 3" is the text "Go to thread {n}". */
export function numbered(title: string) {
  const n = / (\d+)$/.exec(title)?.[1];
  return n ? t(title.slice(0, -n.length) + "{n}", { n }) : t(title);
}
/** A text that depends on `{count}`. The plural English form is its key. */
export function counted(count: number, one: string, other: string, values: Values = {}) {
  const found = active.messages[other];
  const rule = new Intl.PluralRules(active.language).select(count);
  const text = typeof found === "object" ? (found[rule] ?? found.other) : undefined;
  return fill(text ?? (count === 1 ? one : other), { count, ...values });
}
/** `t` for a text with elements in it, which each language can put in another place. */
export function rich(text: string, values: Record<string, ReactNode>): ReactNode {
  return t(text)
    .split(placeholder)
    .map((part, i) => createElement(Fragment, { key: i }, i % 2 ? values[part] : part));
}

/** The language of the texts, for names of days and months inside them. */
export const textLocale = (): string => active.language;
/** The locale dates and numbers use: the system's own, unless the user picked a language. */
export const formatLocale = () => (active.chosen ? active.language : undefined);

let wanted = "";
let loaded = "enfalse";
export async function loadLanguage(setting: "system" | Language) {
  const language = resolveLanguage(setting, navigator.languages);
  const chosen = setting !== "system";
  const request = (wanted = language + chosen);
  if (request === loaded) return;
  let messages: Messages = {};
  if (language !== "en") {
    const response = await fetch(`/i18n/${language}.json`);
    if (!response.ok) throw Error("Could not load this language.");
    messages = await response.json();
  }
  // A later choice can be loaded first.
  if (request !== wanted) return;
  loaded = request;
  active = { language, messages, chosen };
  document.documentElement.lang = language;
  for (const listener of listeners) listener();
}

/** Loads the chosen language and renders the caller again once it is there. */
export function useLanguage(setting: "system" | Language, report: (error: unknown) => void) {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => active,
  );
  useEffect(() => {
    const load = () => void loadLanguage(setting).catch(report);
    load();
    addEventListener("languagechange", load);
    return () => removeEventListener("languagechange", load);
  }, [setting]);
}
