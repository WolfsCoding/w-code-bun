import { Effect, Fiber } from "effect";
import { expect, test } from "bun:test";
import type { AgentEvent, AgentReply } from "@w-code/agents";
import { AgentReplies, agentRepliesLayer, createReplies } from "./agentReplies";

const questions = [{ question: "Which fields?" }, { question: "Which layout?" }];
const file = { name: "sketch.png", file: "/a/sketch.png", prompt: "[Attached image is saved at: /a]" };

function asked() {
  const stop = new AbortController();
  const events: AgentEvent[] = [];
  const channel = createReplies(stop.signal, (event) => events.push(event));
  const reply = channel.ask({ id: "1", name: "Question", detail: "", questions });
  const steps = () => events.flatMap((event) => (event.type === "tool" ? event.value : []));
  return { ...channel, reply, steps, events, stop };
}

test("the agent gets the files of an answer in it, and the timeline keeps what the user wrote", async () => {
  const { respond, reply, steps, events } = asked();
  const given: AgentReply = {
    allow: true,
    answers: { "Which fields?": "Names", "Which layout?": "" },
    files: { "Which fields?": [file], "Which layout?": [file, { name: "note.txt", prompt: "Note" }] },
  };
  expect(respond("1", given)).toBeTrue();
  expect(await reply).toEqual({
    allow: true,
    answers: {
      "Which fields?": "Names\n\n" + file.prompt,
      "Which layout?": file.prompt + "\n\nNote",
    },
  });
  const saved = { name: file.name, file: file.file };
  expect(steps()).toMatchObject([
    {
      name: "Question",
      status: "completed",
      detail: "Which fields? Names, sketch.png\nWhich layout? sketch.png, note.txt",
      asked: [
        { question: "Which fields?", answer: "Names", files: [saved] },
        { question: "Which layout?", files: [saved, { name: "note.txt" }] },
      ],
    },
  ]);
  // The step is there before the card goes, so the timeline never lacks both.
  expect(events.map(({ type }) => type)).toEqual(["input", "tool", "resolved"]);
});

test("a skipped question says so, and one the turn's end left open says nothing", async () => {
  const skipped = asked();
  skipped.respond("1", { allow: false, answers: { "Which fields?": "Not sent" } });
  expect(await skipped.reply).toMatchObject({ allow: false });
  expect(skipped.steps()).toMatchObject([
    { detail: "Which fields? Skipped\nWhich layout? Skipped", asked: questions },
  ]);
  const stopped = asked();
  stopped.stop.abort();
  expect(await stopped.reply).toEqual({ allow: false });
  expect(stopped.steps()).toEqual([]);
});

test("interrupting one approval removes only its card and a closed channel never reopens", async () => {
  const events: AgentEvent[] = [];
  const layer = agentRepliesLayer(new AbortController().signal, (event) => events.push(event));
  const request = { id: "one", name: "Command", detail: "run" };
  await Effect.runPromise(
    Effect.gen(function* () {
      const replies = yield* AgentReplies;
      const first = yield* Effect.forkChild(replies.ask(request), { startImmediately: true });
      const second = yield* Effect.forkChild(replies.ask({ ...request, id: "two" }), {
        startImmediately: true,
      });
      yield* Fiber.interrupt(first);
      expect(replies.pending().map(({ id }) => id)).toEqual(["two"]);
      expect(replies.respond("one", { allow: true })).toBeFalse();
      replies.close();
      expect(yield* Fiber.join(second)).toEqual({ allow: false });
      expect(yield* replies.ask(request)).toEqual({ allow: false });
      expect(events.map(({ type }) => type)).toEqual(["approval", "approval", "resolved", "resolved"]);
    }).pipe(Effect.provide(layer)),
  );
});
