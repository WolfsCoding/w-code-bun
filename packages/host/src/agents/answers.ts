import type { AgentReply, AgentRequest, Asked, ToolStep } from "@w-code/agents";

const isText = (value: unknown): value is string => typeof value === "string" && !!value.trim();

/** What the agent gets for the user's answers, with the files in them. */
export function withFiles({ files, ...reply }: AgentReply): AgentReply {
  if (!files) return reply;
  const answers = { ...reply.answers };
  for (const [question, list] of Object.entries(files))
    answers[question] = [answers[question], ...list.map(({ prompt }) => prompt)]
      .filter(isText)
      .join("\n\n");
  return { ...reply, answers };
}

/** The step that keeps an answered question in the timeline. */
export function answeredStep({ id, questions = [] }: AgentRequest, reply: AgentReply): ToolStep {
  const asked = questions.map(({ question }): Asked => {
    const answer = reply.allow ? reply.answers?.[question] : undefined;
    const files = (reply.allow && reply.files?.[question]) || [];
    return {
      question,
      ...(isText(answer) && { answer }),
      ...(files.length && { files: files.map(({ name, file }) => ({ name, ...(file && { file }) })) }),
    };
  });
  return {
    // A CLI can use its request's id for a step of its own, or for the next request.
    id: `question:${id}:${crypto.randomUUID()}`,
    name: "Question",
    status: "completed",
    detail: asked
      .map(({ question, answer, files = [] }) => {
        const given = [answer, ...files.map(({ name }) => name)].filter(Boolean).join(", ");
        return `${question} ${given || "Skipped"}`;
      })
      .join("\n"),
    asked,
  };
}
