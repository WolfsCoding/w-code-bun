/**
 * What a prompt points at besides files. In the text each one is a Markdown link, so drafts,
 * copies, stashed prompts and sent messages keep it without any extra state.
 */
export type Mention =
  | { kind: "thread"; id: string }
  /** `id` is the full path of the project's folder. */
  | { kind: "project"; id: string }
  | { kind: "model"; provider: string; id: string }
  | { kind: "pull" | "issue"; repository: string; number: number }
  /** A part of a reply. `message` is its place in the thread it was quoted from. */
  | { kind: "quote"; message: number; text: string };
export type QuoteMention = Extract<Mention, { kind: "quote" }>;
export type FoundMention = { mention: Mention; label: string; start: number; end: number };

/** One mention. GitHub links count only with a `#` label, so a link someone wrote stays a link. */
export const mentionPattern = () =>
  /\[(?:([@“][^[\]\n]+)\]\(wcb:(thread|project|model|quote)\/([^\s()]+)|(#\d+[^[\]\n]*)\]\(https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d{0,8}))\)/g;

export function readMention(match: RegExpMatchArray): Omit<FoundMention, "start" | "end"> | undefined {
  const [, name, kind, target, reference, repository, type, number] = match;
  if (reference)
    return {
      label: reference,
      mention: { kind: type === "pull" ? "pull" : "issue", repository, number: Number(number) },
    };
  let parts: string[];
  try {
    parts = target.split("/").map(decodeURIComponent);
  } catch {
    return;
  }
  if (kind === "model")
    return parts.length === 2
      ? { label: name, mention: { kind, provider: parts[0], id: parts[1] } }
      : undefined;
  if (kind === "quote")
    return parts.length === 2
      ? { label: name, mention: { kind, message: Number(parts[0]), text: parts[1] } }
      : undefined;
  if (parts.length === 1 && (kind === "thread" || kind === "project"))
    return { label: name, mention: { kind, id: parts[0] } };
}

export function findMentions(text: string): FoundMention[] {
  return [...text.matchAll(mentionPattern())].flatMap((match) => {
    const found = readMention(match);
    return found ? [{ ...found, start: match.index, end: match.index + match[0].length }] : [];
  });
}

/** Replaces each mention's link. */
export function replaceMentions(text: string, replace: (found: FoundMention) => string) {
  let result = "";
  let at = 0;
  for (const found of findMentions(text)) {
    result += text.slice(at, found.start) + replace(found);
    at = found.end;
  }
  return result + text.slice(at);
}
/** The text as someone reads it, with labels in place of links. */
export const plainMentions = (text: string) => replaceMentions(text, ({ label }) => label);

/** Text as a Markdown quote. */
export const quoteBlock = (text: string) =>
  text
    .trim()
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((line) => ("> " + line).trimEnd())
    .join("\n");
/** Puts what each quote stands for in its place, as a paragraph of its own. */
export function expandQuotes(text: string) {
  const parts: string[] = [];
  let at = 0;
  for (const { mention, start, end } of findMentions(text)) {
    if (mention.kind !== "quote") continue;
    parts.push(text.slice(at, start).trim(), quoteBlock(mention.text));
    at = end;
  }
  return at ? [...parts, text.slice(at).trim()].filter(Boolean).join("\n\n") : text;
}
/** The message box and Markdown read a link of this length well. */
const longestQuote = 16000;
/** A quote for the message box: a chip, or the text itself when it is long. */
export function quoteLink(text: string, message: number) {
  const link = `(wcb:quote/${message}/${encode(text.trim().toWellFormed())})`;
  if (link.length > longestQuote) return quoteBlock(text) + "\n\n";
  // A backtick would open code that runs past the link.
  const label = text.replace(/[[\]\\\s`]+/g, " ").trim();
  const short = label.length > 60 ? label.slice(0, 59).toWellFormed().trimEnd() + "…" : label;
  return `[“${short || "Quote"}”]${link} `;
}

const encode = (part: string) => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29");
export function mentionLink(name: string, mention: Exclude<Mention, QuoteMention>) {
  const label = name.replace(/[[\]\\\s]+/g, " ").trim();
  const short = label.length > 80 ? label.slice(0, 79).trimEnd() + "…" : label;
  switch (mention.kind) {
    case "pull":
    case "issue": {
      const { repository, number } = mention;
      const path = (mention.kind === "pull" ? "/pull/" : "/issues/") + number;
      return `[#${number}${short && " " + short}](https://github.com/${repository}${path})`;
    }
    case "model":
      return `[@${short}](wcb:model/${encode(mention.provider)}/${encode(mention.id)})`;
    default:
      return `[@${short || mention.kind}](wcb:${mention.kind}/${encode(mention.id)})`;
  }
}

/** A pull request or issue in a prompt. The host looks up only those on GitHub. Others stay links. */
export function referenceLink(
  kind: "pull" | "issue",
  item: {
    host?: string;
    repository: string;
    number: number;
    key?: string;
    title: string;
    url: string;
  },
) {
  const { host, repository, number, key = "#" + number, title, url } = item;
  if (!host) return mentionLink(title, { kind, repository, number });
  const label = `${key} ${title}`.replace(/[[\]\\\s]+/g, " ").trim();
  return `[${label}](${url})`;
}

/** The folders of the projects a prompt mentions. */
export const mentionedFolders = (text = "") =>
  findMentions(text).flatMap(({ mention }) => (mention.kind === "project" ? [mention.id] : []));
