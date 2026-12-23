// Adapted from T3 Code packages/shared/src/promptLinks.ts and packages/client-runtime/src/promptLinks.ts.
import type { Found } from "../../../packages/agents/providers";
import type { Provider, Thread } from "../../../packages/protocol";
import { modelsOf, names, type Live } from "../chat/models";

const maxPrompt = 8000;

/** What a link asks for. It comes from outside, so it only ever fills in a draft. */
export type PromptLink = {
  text: string;
  /** How many characters were removed because a reader cannot see them. */
  hidden: number;
  /** `owner/name` on GitHub. */
  repository?: string;
  provider?: string;
  model?: string;
};

// Hidden characters let models read instructions invisible to the person reviewing the prompt.
const hiddenCharacters =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;
// The first alternative is a joiner between two parts of one emoji.
const joiners =
  /((?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))|\u200D/gu;

export function visiblePrompt(raw: string) {
  let hidden = 0;
  const drop = () => {
    hidden++;
    return "";
  };
  const text = raw
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(hiddenCharacters, drop)
    .replace(joiners, (_, inEmoji?: string) => inEmoji ?? drop());
  // The first line of several keeps its indentation.
  const body = text.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
  return { text: body.includes("\n") ? body : body.trim(), hidden };
}

const repositoryPath =
  /^(?:https?:\/\/(?:www\.)?github\.com\/)?([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;
const pullPath =
  /^(?:https?:\/\/(?:www\.)?github\.com\/)?([^/\s#:]+\/[^/\s#]+?)(?:\/pull\/|\/|#)(\d{1,10})\/?$/i;

function readRepository(value: string) {
  const [, owner, name] = repositoryPath.exec(value.trim()) ?? [];
  if (!name || /^\.+$/.test(name)) throw Error("This link names a repository W Code cannot read.");
  return owner + "/" + name;
}

/** Reads a `w-code://new?prompt=…` link. Throws with a message for the user. */
export function readPromptLink(link: string): PromptLink {
  const query = /^w-code:\/\/new\/?\?(.*)$/is.exec(link)?.[1];
  if (query === undefined) throw Error("W Code cannot read this link.");
  const params = new URLSearchParams(query);
  const raw = params.get("prompt") ?? "";
  if (raw.length > maxPrompt)
    throw Error(
      `This prompt is longer than ${maxPrompt.toLocaleString()} characters, so W Code did not open it.`,
    );
  const { text, hidden } = visiblePrompt(raw);
  if (!text && hidden)
    throw Error(
      "This prompt had only hidden characters, so it may be malicious. W Code did not open it.",
    );
  const pull = params.get("pr");
  if (pull !== null) {
    const [, path, number] = pullPath.exec(pull.trim()) ?? [];
    if (!path) throw Error("This link names a pull request W Code cannot read.");
    const repository = readRepository(path);
    const url = `https://github.com/${repository}/pull/${number}`;
    return { text: [text, url].filter(Boolean).join("\n\n"), hidden, repository };
  }
  if (!text) throw Error("This link has no prompt.");
  const repository = params.get("repo");
  return {
    ...{ text, hidden },
    repository: repository === null ? undefined : readRepository(repository),
    provider: params.get("provider")?.trim().toLowerCase() || undefined,
    model: params.get("model")?.trim() || undefined,
  };
}

/** A link that opens W Code with this prompt, or undefined when the prompt cannot go in one. */
export function promptLink(
  prompt: string,
  context: { repository?: string; provider?: string; model?: string } = {},
) {
  if (prompt.length > maxPrompt || !visiblePrompt(prompt).text) return;
  const params = new URLSearchParams({ prompt: prompt.trim() });
  if (context.repository) params.set("repo", context.repository);
  if (context.provider) params.set("provider", context.provider);
  if (context.provider && context.model) params.set("model", context.model);
  return "w-code://new?" + params;
}

const aliases: Record<string, Provider> = {
  codex: "codex",
  claude: "claude",
  claudeagent: "claude",
};

export const linkedProvider = (link: PromptLink) => aliases[link.provider ?? ""];

/** The provider and model a link asks for, or what stands in for them with a note that says so. */
export function linkedModel(
  link: PromptLink,
  available: Found,
  live: Live,
): { choice: Partial<Pick<Thread, "provider" | "model">>; note?: string } {
  if (!link.provider) return { choice: {} };
  const provider = linkedProvider(link);
  if (!provider || !available[provider])
    return {
      choice: {},
      note: `The link asked for ${provider ? names[provider] : link.provider.slice(0, 40)}, which is not set up here, so your default model is used.`,
    };
  const wanted = link.model?.toLowerCase();
  const model = modelsOf(live, { provider }).find(
    ({ id, name }) => id.toLowerCase() === wanted || name.toLowerCase() === wanted,
  );
  if (model || !wanted) return { choice: { provider, model: model?.id ?? "" } };
  return {
    choice: { provider, model: "" },
    note: `The link asked for ${link.model!.slice(0, 80)}, which ${names[provider]} does not offer here, so its default model is used.`,
  };
}
