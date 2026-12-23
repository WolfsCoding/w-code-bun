import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { AgentReply, AgentRequest } from "../../../../packages/agents";
import { Button, kit, Label, press, Problem, useWork } from "../ui/kit";
import { color, mono, TOUCH } from "../ui/theme";

/** What an agent waits for: a yes or no to what it wants to do, or answers to its questions. */
export function Request(props: { request: AgentRequest; answer: (reply: AgentReply) => Promise<void> }) {
  const { name, detail, questions = [], secret } = props.request;
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [written, setWritten] = useState<Record<number, string>>({});
  const { busy, problem, run } = useWork();
  const answers = Object.fromEntries(
    questions.map(({ question }, i) => [
      question,
      [...(picked[i] ?? []), written[i]?.trim()].filter(Boolean).join(", "),
    ]),
  );
  const isAnswered = questions.every(({ question }) => answers[question]);
  return (
    <View
      style={styles.card}
      role="group"
      aria-label={questions.length ? "Agent questions" : "Approval required"}
    >
      <Label style={styles.title}>
        {secret
          ? "The agent needs a secret"
          : questions.length
            ? "The agent has a question"
            : "Approval required"}
      </Label>
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
        {secret && (
          <Label>
            {[detail, `Type ${secret.names.join(", ")} in W Code on your computer.`]
              .filter(Boolean)
              .join("\n")}
          </Label>
        )}
        {!questions.length && !secret && (
          <Text style={styles.detail} selectable>
            {name === "Command" && detail ? detail : [name, detail].filter(Boolean).join("\n")}
          </Text>
        )}
        {questions.map(({ question, options = [], multiSelect }, i) => (
          <View key={i} style={styles.question}>
            <Label>{question}</Label>
            {options.map(({ label, description }) => {
              const mine = picked[i] ?? [];
              const isPicked = mine.includes(label);
              return (
                <Pressable
                  key={label}
                  role={multiSelect ? "checkbox" : "radio"}
                  aria-checked={isPicked}
                  style={press([styles.option, isPicked && styles.picked])}
                  onPress={() => {
                    const others = multiSelect ? mine.filter((item) => item !== label) : [];
                    setPicked({ ...picked, [i]: isPicked ? others : [...others, label] });
                    if (!multiSelect) setWritten({ ...written, [i]: "" });
                  }}
                >
                  <Label>{label}</Label>
                  {!!description && <Label style={kit.small}>{description}</Label>}
                </Pressable>
              );
            })}
            <AnswerField
              label={"Answer to: " + question}
              value={written[i] ?? ""}
              onChange={(text) => {
                setWritten({ ...written, [i]: text });
                if (!multiSelect && text) setPicked({ ...picked, [i]: [] });
              }}
            />
          </View>
        ))}
      </ScrollView>
      <Problem>{problem}</Problem>
      <View style={styles.actions}>
        <Button
          style={styles.action}
          disabled={busy}
          onPress={() => run(() => props.answer({ allow: false }))}
        >
          {questions.length ? "Skip" : "Decline"}
        </Button>
        {!secret && (
          <Button
            kind="main"
            style={styles.action}
            disabled={busy || !isAnswered}
            onPress={() =>
              run(() => props.answer(questions.length ? { allow: true, answers } : { allow: true }))
            }
          >
            {questions.length ? "Send answer" : "Approve"}
          </Button>
        )}
      </View>
    </View>
  );
}
const AnswerField = (props: { label: string; value: string; onChange: (text: string) => void }) => (
  <TextInput
    aria-label={props.label}
    placeholder="Write an answer…"
    placeholderTextColor={color.muted}
    value={props.value}
    onChangeText={props.onChange}
    style={kit.input}
  />
);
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
  question: { gap: 8, marginBottom: 12 },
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
  actions: { flexDirection: "row", gap: 10 },
  action: { flex: 1 },
});
