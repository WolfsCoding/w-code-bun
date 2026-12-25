import type { Attachment, FollowUp } from "../../../packages/protocol";
import { mentionedFolders } from "../../../packages/protocol/mentions";
import { snapShotPrompt } from "../../../packages/snapshots";

/** What the provider reads for an attachment. An image travels beside the prompt as well. */
export function attachmentPrompt(attachment: Attachment) {
  const { name, text, folder, secret, file, image, source, comment } = attachment;
  if (source) return snapShotPrompt(source);
  if (comment !== undefined) return ["Comment on " + name, text, comment].join("\n");
  // The wording of T3 Code's attachmentPrompt.ts.
  const quoted = text === undefined ? [] : ["Attached file " + JSON.stringify(name) + ":\n" + text];
  if (file)
    return [
      `[Attached ${image ? "image" : "file"} ${JSON.stringify(name)} is saved at: ${file}]`,
      ...quoted,
    ].join("\n");
  if (folder) return "Attached folder: `" + name + "`";
  // The wording of T3 Code's pastedSecretReference.
  if (secret) return `${name} (saved in \`${secret}\`; read it inside commands and never print it)`;
  return quoted[0];
}

/** Whether there is anything to send. Files need no text. */
export const hasContent = (text: string, attachments?: Attachment[]) =>
  !!text.trim() || !!attachments?.length;

/** What the sent message lists. */
export const attachmentLabel = ({ name, folder, secret, source, comment }: Attachment) =>
  comment !== undefined
    ? name + ": " + comment
    : folder
      ? name + " (folder)"
      : secret
        ? name + " (secret)"
        : source
          ? "SnapShot · " + name
          : name;

/** The folders a message hands to the agent: attached ones and those of mentioned projects. */
export const attachedFolders = ({ attachments, text }: Partial<FollowUp>) => [
  ...(attachments?.flatMap((item) => (item.folder ? [item.name] : [])) ?? []),
  ...mentionedFolders(text),
];

/** Adds to a draft. A folder is attached once, and a new secret replaces the one with its name. */
export function addAttachments(current: Attachment[], added: Attachment[]) {
  const replaced = (old: Attachment) =>
    added.some(
      (item) => item.name === old.name && ((item.folder && old.folder) || (item.secret && old.secret)),
    );
  return [...current.filter((item) => !replaced(item)), ...added];
}

export const secretName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// The key shapes, the assignment and the public prefixes of T3 Code's secretRequest.ts. They match
// whole tokens on documented prefixes and lengths, since a false match interrupts a plain paste.
// Group 1 is the prefix. `random` asks the rest for the mix of characters a random key has.
const keyShapes: { name: string; pattern: RegExp; random?: "alnum" | "letters" }[] = [
  { name: "OPENROUTER_API_KEY", pattern: /^(sk-or-v1-)[0-9a-f]{64}$/ },
  {
    name: "ANTHROPIC_API_KEY",
    pattern: /^(sk-ant-(?:api03|admin01)-)[A-Za-z0-9_-]{93}AA$/,
    random: "alnum",
  },
  {
    name: "CLAUDE_CODE_OAUTH_TOKEN",
    pattern: /^(sk-ant-oat01-)[A-Za-z0-9_-]{80,120}$/,
    random: "alnum",
  },
  {
    name: "OPENAI_API_KEY",
    pattern:
      /^(sk-(?:proj|svcacct|admin)-)(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})$/,
    random: "alnum",
  },
  {
    name: "OPENAI_API_KEY",
    pattern: /^(sk-)[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}$/,
    random: "alnum",
  },
  { name: "GITHUB_TOKEN", pattern: /^(gh[pousr]_)[A-Za-z0-9]{36}$/, random: "alnum" },
  {
    name: "GITHUB_TOKEN",
    pattern: /^(github_pat_)[A-Za-z0-9]{22}_[A-Za-z0-9]{59}$/,
    random: "alnum",
  },
  { name: "GOOGLE_API_KEY", pattern: /^(AIza)[0-9A-Za-z_-]{35}$/, random: "alnum" },
  { name: "GROQ_API_KEY", pattern: /^(gsk_)[A-Za-z0-9]{52}$/, random: "alnum" },
  { name: "XAI_API_KEY", pattern: /^(xai-)[A-Za-z0-9]{80}$/, random: "alnum" },
  { name: "HF_TOKEN", pattern: /^(hf_)[A-Za-z]{34}$/, random: "letters" },
  { name: "PERPLEXITY_API_KEY", pattern: /^(pplx-)[A-Za-z0-9]{48}$/, random: "alnum" },
  { name: "REPLICATE_API_TOKEN", pattern: /^(r8_)[A-Za-z0-9]{37}$/, random: "alnum" },
  {
    name: "STRIPE_SECRET_KEY",
    pattern: /^((?:sk|rk)_(?:live|test)_)[A-Za-z0-9]{24,247}$/,
    random: "alnum",
  },
  { name: "NPM_TOKEN", pattern: /^(npm_)[A-Za-z0-9]{36}$/, random: "alnum" },
  { name: "LINEAR_API_KEY", pattern: /^(lin_api_)[A-Za-z0-9]{40}$/, random: "alnum" },
  {
    name: "SENDGRID_API_KEY",
    pattern: /^(SG\.)[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/,
    random: "alnum",
  },
  { name: "SLACK_TOKEN", pattern: /^(xox[bp]-)\d{6,}-\d{6,}(?:-\d{6,})?-[A-Za-z0-9]{24,64}$/ },
];
const assignment =
  /^(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]{0,63})[ \t]*=[ \t]*(["']?)([^\s"'#]+)\2(?:[ \t]*#.*)?$/;
// Build tools ship variables with these prefixes to the browser, so their values are public.
const publicName =
  /^(?:NEXT_PUBLIC|NUXT_PUBLIC|EXPO_PUBLIC|PUBLIC|VITE|REACT_APP|VUE_APP|GATSBY|STORYBOOK)_/i;

/** The key when the whole text is one known API key, or one `NAME=key`. */
export function detectSecret(text: string): { name: string; value: string } | undefined {
  const trimmed = text.trim();
  if (trimmed.length > 512) return;
  const assigned = assignment.exec(trimmed);
  if (assigned && publicName.test(assigned[1])) return;
  const value = assigned?.[3] ?? trimmed;
  for (const { name, pattern, random } of keyShapes) {
    const match = pattern.exec(value);
    if (!match) continue;
    const body = value.slice(match[1].length);
    if (random && !(/[a-z]/.test(body) && /[A-Z]{2}/.test(body))) return;
    if (random === "alnum" && !/\d/.test(body)) return;
    return { name: assigned?.[1] ?? name, value };
  }
}
