/** The languages of the interface, each by its own name. */
export const languages = {
  en: "English",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  ja: "日本語",
  ko: "한국어",
  pl: "Polski",
  "pt-BR": "Português (Brasil)",
  ru: "Русский",
  sv: "Svenska",
  zh: "中文（简体）",
};
export type Language = keyof typeof languages;
const ids = Object.keys(languages) as Language[];

/** The chosen language, or the first one the system prefers that there is a translation for. */
export function resolveLanguage(setting: "system" | Language, preferred: readonly string[]): Language {
  if (setting !== "system") return setting;
  for (const tag of preferred) {
    const wanted = tag.toLowerCase();
    const base = wanted.split("-")[0];
    const match =
      ids.find((id) => id.toLowerCase() === wanted) ??
      ids.find((id) => id.toLowerCase().split("-")[0] === base);
    if (match) return match;
  }
  return "en";
}
