// The tool and its wording follow request_secret of T3 Code's orchestrator toolkit. See licenses/t3code.txt.
import { agentTool } from "./agentServer";

const page = (url: string) => {
  const { protocol, host } = URL.parse(url) ?? {};
  return !!host && (protocol === "https:" || protocol === "http:");
};

/** Lets an agent ask for values that only the user has. It gets files, never the values. */
export const requestSecret = agentTool({
  name: "request_secret",
  description:
    'Ask the user for passwords, keys or codes in a private card, one entry in `names` per value. Open it, don\'t offer it, and never ask for a secret in the conversation. Returns a file per name. Read it only inside the command that needs it, e.g. `deploy --token "$(cat <file>)"`, and never print it.',
  effect: "read",
  always: true,
  fields: {
    names: {
      type: "array",
      items: { type: "string" },
      maxItems: 8,
      description: "What to enter, such as NPM_TOKEN or One-time code.",
    },
    reason: { type: "string", maxLength: 1000, description: "What you need it for." },
    url: { type: "string", maxLength: 2000, description: "The page where the user finds it." },
  },
  required: ["names", "reason"],
  check({ names, url }) {
    if (!names.length || new Set(names).size < names.length)
      throw Error("Give each value its own name.");
    if (!names.every((name) => name.trim() && name.length <= 80 && !/[\r\n]/.test(name)))
      throw Error("A name is one line of up to 80 characters.");
    if (url !== undefined && !page(url)) throw Error("url must be an http or https address.");
  },
  async run({ names, reason, url }, caller) {
    const { allow, answers } = await caller.ask({
      id: crypto.randomUUID(),
      name: "Secret",
      detail: reason,
      secret: { names, ...(url === undefined ? {} : { url }) },
    });
    caller.signal.throwIfAborted();
    if (!allow || !answers)
      throw Error(
        "The user declined. Don't ask for it in the conversation or another way. Say what is blocked and go on without it.",
      );
    return {
      files: answers,
      note: "The files last 24 hours. Read them inside commands and never print them.",
    };
  },
});
