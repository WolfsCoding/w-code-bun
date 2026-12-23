/**
 * What a prompt points at besides files. In the text each one is a Markdown link, so drafts,
 * copies, stashed prompts and sent messages keep it without any extra state.
 */
export type Mention =
  | { kind: "thread"; id: string }
  /** `id` is the full path of the project's folder. */
  | { kind: "project"; id: string }
  | { kind: "model"; provider: string; id: string }
  | { kind: "pull" | "issue"; repository: string; number: number };
export type FoundMention = { mention: Mention; label: string; start: number; end: number };

/** One mention. GitHub links count only with a `#` label, so a link someone wrote stays a link. */
export const mentionPattern = () =>
  /\[(?:(@[^[\]\n]+)\]\(wcb:(thread|project|model)\/([^\s()]+)|(#\d+[^[\]\n]*)\]\(https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d{0,8}))\)/g;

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

const encode = (part: string) => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29");
export function mentionLink(name: string, mention: Mention) {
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
