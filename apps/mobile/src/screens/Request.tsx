import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { AgentReply, AgentRequest } from "@w-code/agents";
import type { AgentQuestion } from "@w-code/agents/requests";
import { Markdown } from "../ui/Markdown";
import { Button, kit, Label, press, Problem, useWork } from "../ui/kit";
import { color, mono, TOUCH } from "../ui/theme";

/*
 * What newer computers add. Without `session` or `project` a request can only be approved once, and
 * a computer that does not know `remember` takes the reply for a single approval.
 */
type Lasting = {
  /** What an approval that lasts covers, in words. */
  session?: string;
  project?: object;
};
type Reply = AgentReply & { remember?: "session" | "project" };
type Option = NonNullable<AgentQuestion["options"]>[number] & {
  /** Markdown that shows what the option means. */
  preview?: string;
};
type Props = {
  request: AgentRequest & Lasting;
  answer: (reply: Reply) => Promise<void>;
  /** Stops the agent, which declines the request too. */
  stop: () => Promise<void>;
  /** Takes an answer the user typed and then replaced by an option. */
  keep: (text: string) => void;
};

/** What an agent waits for: a yes or no to what it wants to do, or answers to its questions. */
export function Request(props: Props) {
  const { secret, questions } = props.request;
  if (questions?.length) return <Questions {...props} questions={questions} />;
  return secret ? <Secret {...props} secret={secret} /> : <Approval {...props} />;
}

function Approval({ request: { name, detail, session, project }, answer, stop }: Props) {
  const { busy, problem, run } = useWork();
  const reply = (value: Reply) => () => run(() => answer(value));
  return (
    <View style={styles.card} role="group" aria-label="Approval required">
      <Label style={styles.title}>Approval required</Label>
      <ScrollView style={styles.scroll}>
        <Text style={styles.detail} selectable>
          {name === "Command" && detail ? detail : [name, detail].filter(Boolean).join("\n")}
        </Text>
      </ScrollView>
      {!!session && (
        <Label style={kit.small}>
          {`“Always allow” covers ${session}. This session lasts until W Code closes or this thread’s permissions change.` +
            (project
              ? " This project means all its threads, until you take it back in Settings on the computer."
              : "")}
        </Label>
      )}
      <Problem>{problem}</Problem>
      {!!session && (
        <Button disabled={busy} onPress={reply({ allow: true, remember: "session" })}>
          Always allow this session
        </Button>
      )}
      {!!project && (
        <Button disabled={busy} onPress={reply({ allow: true, remember: "project" })}>
          Always allow in this project
        </Button>
      )}
      <View style={styles.actions}>
        <Button style={styles.action} disabled={busy} onPress={() => run(stop)}>
          Cancel
        </Button>
        <Button style={styles.action} disabled={busy} onPress={reply({ allow: false })}>
          Decline
        </Button>
        <Button kind="main" style={styles.action} disabled={busy} onPress={reply({ allow: true })}>
          Approve
        </Button>
      </View>
    </View>
  );
}

function Secret(props: Props & { secret: { names: string[] } }) {
  const { busy, problem, run } = useWork();
  const where = `Type ${props.secret.names.join(", ")} in W Code on your computer.`;
  return (
    <View style={styles.card} role="group" aria-label="Secret required">
      <Label style={styles.title}>The agent needs a secret</Label>
      <Label>{[props.request.detail, where].filter(Boolean).join("\n")}</Label>
      <Problem>{problem}</Problem>
      <Button disabled={busy} onPress={() => run(() => props.answer({ allow: false }))}>
        Decline
      </Button>
    </View>
  );
}

type Answer = { picked: string[]; written: string };
/** Half-written answers by request, so that another screen can be opened in between. */
const drafts = new Map<string, { at: number; answers: Answer[] }>();
const words = ({ picked, written }: Answer) => [...picked, written.trim()].filter(Boolean).join(", ");

/** One question at a time, as in the workbench. */
function Questions({ request, questions, answer, keep }: Props & { questions: AgentQuestion[] }) {
  const { id } = request;
  const { busy, problem, run } = useWork();
  const [draft, setDraft] = useState(
    () => drafts.get(id) ?? { at: 0, answers: questions.map(() => ({ picked: [], written: "" })) },
  );
  const { at, answers } = draft;
  const { header, question, options = [], multiSelect } = questions[at];
  const { picked, written } = answers[at];
  const isLast = at === questions.length - 1;
  function change(next: Partial<typeof draft>) {
    const now = { ...draft, ...next };
    drafts.set(id, now);
    setDraft(now);
  }
  const write = (next: Answer) =>
    change({ answers: answers.map((item, i) => (i === at ? next : item)) });
  const send = (reply: Reply) =>
    run(async () => {
      await answer(reply);
      drafts.delete(id);
    });
  return (
    <View style={styles.card} role="group" aria-label="Agent questions">
      <View style={styles.actions}>
        <Label style={[styles.title, styles.action]}>
          {header?.trim() || "The agent has a question"}
        </Label>
        {questions.length > 1 && <Label style={kit.small}>{`${at + 1} of ${questions.length}`}</Label>}
      </View>
      <ScrollView key={at} style={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.question}>
          <Markdown>{question}</Markdown>
          {options.map(({ label, description, preview }: Option) => {
            const isPicked = picked.includes(label);
            return (
              <View key={label} style={styles.choice}>
                <Pressable
                  role={multiSelect ? "checkbox" : "radio"}
                  aria-checked={isPicked}
                  style={press([styles.option, isPicked && styles.picked])}
                  onPress={() => {
                    const others = multiSelect ? picked.filter((item) => item !== label) : [];
                    if (!multiSelect && written.trim()) keep(written.trim());
                    write({
                      picked: isPicked ? others : [...others, label],
                      written: multiSelect ? written : "",
                    });
                  }}
                >
                  <Label>{label}</Label>
                  {!!description && <Label style={kit.small}>{description}</Label>}
                </Pressable>
                {!!preview && isPicked && <Markdown>{preview}</Markdown>}
              </View>
            );
          })}
          <TextInput
            aria-label={"Answer to: " + question}
            placeholder="Write an answer…"
            placeholderTextColor={color.muted}
            value={written}
            onChangeText={(text) => write({ picked: !multiSelect && text ? [] : picked, written: text })}
            style={kit.input}
          />
        </View>
      </ScrollView>
      <Problem>{problem}</Problem>
      <View style={styles.actions}>
        {at > 0 && (
          <Button style={styles.action} disabled={busy} onPress={() => change({ at: at - 1 })}>
            Previous
          </Button>
        )}
        <Button style={styles.action} disabled={busy} onPress={() => send({ allow: false })}>
          Skip
        </Button>
        <Button
          kind="main"
          style={styles.action}
          disabled={busy || !(isLast ? answers.every(words) : words(answers[at]))}
          onPress={() =>
            isLast
              ? send({
                  allow: true,
                  answers: Object.fromEntries(
                    questions.map(({ question }, i) => [question, words(answers[i])]),
                  ),
                })
              : change({ at: at + 1 })
          }
        >
          {isLast ? "Send answer" : "Next"}
        </Button>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  card: {
    margin: 12,
    padding: 14,
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: color.warning,
    backgroundColor: color.bar,
  },
  title: { color: color.warning, fontWeight: "600" },
  scroll: { maxHeight: 280 },
  detail: { color: color.fg, fontFamily: mono, fontSize: 14, lineHeight: 20 },
  question: { gap: 8 },
  choice: { gap: 8 },
  option: {
    minHeight: TOUCH,
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: color.inputEdge,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  picked: { borderColor: color.blue, backgroundColor: "#263e63" },
  actions: { flexDirection: "row", alignItems: "center", gap: 10 },
  action: { flex: 1 },
});
