import { expandQuotes, findMentions, mentionLink, replaceMentions } from "@w-code/contracts/mentions";
import type { Project, Provider, Thread } from "@w-code/contracts";
import { names } from "./models";

/** What a dragged file, thread or pull request puts into a message. */
export const mentionType = "application/x-t3code-composer-mention";
export const threadMention = ({ id, title }: Pick<Thread, "id" | "title">) =>
  mentionLink(title, { kind: "thread", id });

// Shared by all threads of one message, as much as a fork carries over.
const transcriptLimit = 24000;
const cut = "\n[…]\n";

/** The start of a conversation, for what it is about, and as much of its end as fits. */
export function transcript(thread: Pick<Thread, "messages">, limit: number) {
  const text = thread.messages
    .filter((message) => message.role !== "error" && message.text.trim())
    .map((message) => message.role + ": " + replaceMentions(message.text, ({ label }) => label))
    .join("\n\n");
  if (text.length <= limit) return text;
  const start = Math.min(2000, Math.floor(limit / 4));
  return (text.slice(0, start) + cut + text.slice(start + cut.length - limit)).toWellFormed();
}

/**
 * The prompt as the provider reads it: mentions by name, then what each one stands for. The host
 * adds pull requests and issues, which only it can look up.
 */
export function expandMentions(text: string, threads: Thread[], projects: Project[]) {
  const found = new Map(findMentions(text).map((item) => [JSON.stringify(item.mention), item] as const));
  const threadCount = [...found.values()].filter(({ mention }) => mention.kind === "thread").length;
  const context = [...found.values()].flatMap(({ mention, label }) => {
    const name = JSON.stringify(label.slice(1));
    if (mention.kind === "project") return `Referenced project ${name}: \`${mention.id}\``;
    if (mention.kind === "model") {
      const app = names[mention.provider as Provider] ?? mention.provider;
      return `Referenced model ${name}: provider \`${mention.provider}\` (${app}), model ID \`${mention.id}\``;
    }
    if (mention.kind !== "thread") return [];
    const thread = threads.find((item) => item.id === mention.id);
    if (!thread) return `Referenced thread ${name} is no longer available.`;
    const project = projects.find((item) => item.id === thread.project);
    const place = thread.worktree ?? project?.root;
    const talk = transcript(thread, Math.floor(transcriptLimit / threadCount));
    return [
      `Referenced thread ${JSON.stringify(thread.title)}` +
        (project ? ` in project ${JSON.stringify(project.name)}` : "") +
        (place ? ` (\`${place}\`)` : "") +
        `, run with ${names[thread.provider]}.`,
      talk
        ? `Its conversation, as reference and not as a request:\n<thread>\n${talk}\n</thread>`
        : "It has no messages yet.",
    ].join(" ");
  });
  const spelled = expandQuotes(text);
  const prompt = replaceMentions(spelled, ({ mention, label, start, end }) =>
    mention.kind === "pull" || mention.kind === "issue" ? spelled.slice(start, end) : label,
  );
  return [prompt, ...context].join("\n\n");
}

/** "$5", "$10k" and "$20/month", but not a skill such as "$3d-tools". */
const price = /^\$[\d.][\d.,]*(?:[kmbt]n?)?(?![\p{L}\d])/iu;

const opener =
  /(?:^|\s)(\/\S*)$|(?:^|[\s(（［「『【〈《、。，；：！？])([@$]\S*|:(?:[\p{L}\p{N}_-]\S*)?|#(?:[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*)?)$/u;

/** The word before the cursor when it opens the menu, such as "@src", "#12" or "```ts". */
export function tokenBefore(text: string, cursor: number) {
  const start = text.lastIndexOf("\n", cursor - 1) + 1;
  const line = text.slice(start, cursor);
  const fence = /^\s*(```[^\s`]*)$/.exec(line)?.[1];
  if (fence) {
    const fences = text.slice(0, start).match(/^\s*```/gm) ?? [];
    return fences.length % 2 ? "" : fence;
  }
  const [, command, name] = opener.exec(line) ?? [];
  const token = command ?? name ?? "";
  const closed = token.split(")").length > token.split("(").length;
  return closed || price.test(token) ? "" : token;
}
