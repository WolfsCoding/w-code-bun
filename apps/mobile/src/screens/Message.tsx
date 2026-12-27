import { memo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Message as Data } from "@w-code/contracts";
import { isUserStop, workDuration } from "@w-code/web/chat/work";
import { ownText, sentFiles } from "../core/files";
import { piecesOf, stepText } from "../core/work";
import { kit, Label, press, Problem, useWork } from "../ui/kit";
import { Code, Markdown } from "../ui/Markdown";
import { color, mono } from "../ui/theme";
import { Files } from "./Attach";

type Steps = NonNullable<Data["steps"]>;
const counted = (steps: number) => steps + (steps === 1 ? " step" : " steps");
function Steps({ steps, isLive }: { steps: Steps; isLive: boolean }) {
  const [open, setOpen] = useState(false);
  const failed = steps.filter(({ status }) => status === "failed").length;
  const count = counted(steps.length);
  return (
    <View>
      <Pressable
        role="button"
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={press(styles.steps)}
      >
        <Text style={styles.step} numberOfLines={1}>
          {isLive ? stepText(steps[steps.length - 1]) : count + (failed ? `, ${failed} failed` : "")}
        </Text>
      </Pressable>
      {open &&
        steps.map((step) => (
          <View key={step.id} style={styles.opened}>
            <Text style={[styles.step, step.status === "failed" && { color: color.negative }]}>
              {stepText(step)}
            </Text>
            {!!step.output && <Code>{step.output.slice(0, 20_000)}</Code>}
          </View>
        ))}
    </View>
  );
}
const Mine = ({ children }: { children: string }) => (
  <View style={styles.mine}>
    <Text style={kit.text} selectable>
      {children}
    </Text>
  </View>
);

/** `activity` is what the agent does right now, on the reply it is writing. */
export const Message = memo(function Message({
  message: saved,
  wholeMessages,
  activity,
  isFound,
}: {
  message: Data;
  /** Gets the tool calls the computer keeps apart. */
  wholeMessages: (messages: Data[]) => Promise<Data[]>;
  activity?: string;
  /** A search led to this one. */
  isFound?: boolean;
}) {
  const [whole, setWhole] = useState<Data>();
  const { busy, problem, run } = useWork();
  const message = saved.steps ? saved : (whole ?? saved);
  const apart = message.steps ? 0 : (message.stepCount ?? 0);
  const row = [styles.row, isFound && styles.found];
  if (message.role === "user") {
    const files = sentFiles(message);
    const text = ownText(message.text, files);
    return (
      <View style={row}>
        {files.length > 0 && (
          <View style={styles.files}>
            <Files files={files} />
          </View>
        )}
        {!!text && <Mine>{text}</Mine>}
      </View>
    );
  }
  if (message.role === "error")
    return (
      <View style={styles.row}>
        <Label style={{ color: isUserStop(message) ? color.muted : color.negative }}>
          {message.text}
        </Label>
      </View>
    );
  const pieces = piecesOf(message);
  const duration = workDuration(message);
  return (
    <View style={row}>
      {apart > 0 && (
        <Pressable
          role="button"
          disabled={busy}
          onPress={() => run(async () => setWhole((await wholeMessages([saved]))[0]))}
          style={press(styles.steps)}
        >
          <Text style={styles.step}>{busy ? "Loading…" : "Show " + counted(apart)}</Text>
        </Pressable>
      )}
      <Problem>{problem}</Problem>
      {pieces.map((piece, i) =>
        "steps" in piece ? (
          <Steps
            key={i}
            steps={piece.steps}
            isLive={!!activity && i === pieces.length - 1 && !message.text}
          />
        ) : piece.steer ? (
          <View key={i} style={styles.steer}>
            <Label style={kit.small}>↪ Steer</Label>
            <Mine>{piece.text}</Mine>
          </View>
        ) : (
          <Markdown key={i}>{piece.text}</Markdown>
        ),
      )}
      {!!message.text && <Markdown>{message.text}</Markdown>}
      {activity ? (
        <Label style={styles.activity}>{activity}</Label>
      ) : (
        !!duration && <Label style={kit.small}>{duration}</Label>
      )}
    </View>
  );
});
const styles = StyleSheet.create({
  row: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
  },
  found: { backgroundColor: color.bar, borderRadius: 12 },
  files: { alignSelf: "flex-end", maxWidth: "100%" },
  steer: { alignItems: "flex-end", gap: 4 },
  mine: {
    alignSelf: "flex-end",
    maxWidth: "88%",
    backgroundColor: color.raised,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  steps: { minHeight: 40, justifyContent: "center", borderRadius: 8 },
  step: { color: color.muted, fontFamily: mono, fontSize: 13, lineHeight: 19 },
  opened: { gap: 6, paddingVertical: 6, paddingLeft: 10, borderLeftWidth: 2, borderColor: color.edge },
  activity: { color: color.blue, fontSize: 14 },
});
