import type { RunAccess } from "./access";
import type { AcpExtras } from "./acp";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === "object";
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/** Grok takes its mode from the command line, where it wins over the user's configuration. */
export const grokArgs = (access?: RunAccess) =>
  access === "full-access"
    ? ["agent", "--always-approve", "stdio"]
    : ["--permission-mode", access === "auto" ? "auto" : "default", "agent", "stdio"];

/** `grok models` ends well either way, so only its words tell. */
export const grokStatus = (output: string) =>
  /not (authenticated|logged in)/i.test(output)
    ? { signedIn: false }
    : /you are logged in/i.test(output)
      ? { signedIn: true }
      : {};

/** A question of Grok's as the form that ACP has for it, and the answer the way Grok takes it. */
function question(method: string, params: Json) {
  if (!/^_?x\.ai\/ask_user_question$/.test(method)) return;
  const asked = isRecord(params.params) ? params.params : params;
  const questions = Array.isArray(asked.questions) ? asked.questions.filter(isRecord) : [];
  if (!questions.length) return;
  const entries = questions.flatMap(({ question, options, multiSelect }, index) => {
    const labels = Array.isArray(options) ? options.filter(isRecord) : [];
    const choices = labels.map(({ label, description }) => ({
      const: label,
      title: label,
      description,
    }));
    const id = "q" + index;
    const field = !choices.length
      ? { type: "string" }
      : multiSelect === true
        ? { type: "array", items: { anyOf: choices } }
        : { type: "string", oneOf: choices };
    return [
      [id, { ...field, description: question }],
      ...(choices.length ? [[id + "_custom", { type: "string" }]] : []),
    ];
  });
  return {
    form: { requestedSchema: { type: "object", properties: Object.fromEntries(entries) } },
    answer({ action, content }: Json): Json {
      if (action !== "accept" || !isRecord(content)) return { outcome: "cancelled" };
      const answers: Record<string, string[]> = {};
      const annotations: Record<string, { notes: string }> = {};
      for (const [index, { question, options }] of questions.entries()) {
        const value = content["q" + index];
        const closed = Array.isArray(options) && options.length > 0;
        const own = text(closed ? content[`q${index}_custom`] : value);
        const picked = closed && value !== undefined ? [value].flat().map(String) : [];
        if (!picked.length && !own) continue;
        answers[String(question)] = picked.length ? picked : ["Other"];
        if (own) annotations[String(question)] = { notes: own };
      }
      return {
        outcome: "accepted",
        answers,
        ...(Object.keys(annotations).length && { annotations }),
      };
    },
  };
}

const isOwnUpdate = (method: string) => /^_?x\.ai\/session(_notification|\/update)$/.test(method);
export const grokExtras: AcpExtras = {
  // Without it Grok refuses in Auto what it would ask about.
  hello: { clientType: "extension" },
  images: true,
  // It can leave `session/load` without an answer after it repeated the conversation.
  quietLoad: true,
  question,
  update(method, params) {
    const { update, sessionId, _meta: meta } = params;
    if (method === "session/update" && isRecord(meta) && typeof meta.totalTokens === "number")
      return {
        update: { sessionUpdate: "usage_update", used: meta.totalTokens },
        session: text(sessionId),
      };
    if (!isOwnUpdate(method) || !isRecord(update)) return;
    const { sessionUpdate, child_session_id: child, status, output, error } = update;
    if (sessionUpdate !== "subagent_finished" || typeof child !== "string") return;
    const stopReason = { completed: "end_turn", cancelled: "cancelled" }[status as string] ?? "failed";
    const report = text(output) ?? text(error);
    return {
      update: {
        sessionUpdate: "subagent_update",
        sessionId: child,
        state: { state: "idle", stopReason, report },
      },
    };
  },
  /** Grok can also leave a prompt without an answer, and tells its end in a notification. */
  ended(method, params, promptId) {
    const update = isRecord(params.update) ? params.update : {};
    const over =
      /^_?x\.ai\/session\/prompt_complete$/.test(method) && params.promptId === promptId
        ? params
        : isOwnUpdate(method) &&
            update.sessionUpdate === "turn_completed" &&
            (update.prompt_id ?? update.promptId) === promptId
          ? update
          : undefined;
    if (!over) return;
    const stopReason = text(over.stopReason) ?? text(over.stop_reason) ?? "end_turn";
    if (stopReason === "rate_limit") throw Error("Grok's usage limit is reached. Try again later.");
    if (stopReason === "error")
      throw Error(
        text(over.agentResult) ?? text(over.agent_result) ?? "Grok ended the turn with an error.",
      );
    return stopReason;
  },
};
