import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { age } from "../../../workbench/app/state";
import { changeDraft, dropDraft } from "../core/drafts";
import { Button, kit, Label, Problem, Sheet, useWork } from "../ui/kit";
import { Markdown } from "../ui/Markdown";
import { color } from "../ui/theme";
import { useDraft } from "./Attach";

export const ago = (date: string) => {
  const text = age(Date.parse(date));
  return text === "now" ? text : text + " ago";
};
/** Text that people on a tracker wrote. Its HTML is for a browser, and its comments for nobody. */
export const Written = ({ text }: { text: string }) => (
  <Markdown>{text.replace(/<!--[^]*?-->/g, "").trim()}</Markdown>
);
export function Remark(props: { author: string; date: string; note?: string; text: string }) {
  return (
    <View style={styles.remark}>
      <Label style={kit.small}>
        {[props.author, props.note, ago(props.date)].filter(Boolean).join(" · ")}
      </Label>
      {!!props.text.trim() && <Written text={props.text} />}
    </View>
  );
}
/** Writes a comment. What was typed stays until it was sent. */
export function Say(props: {
  draft: string;
  label: string;
  submit: string;
  send: (text: string) => Promise<unknown>;
}) {
  const { draft, label } = props;
  const { text } = useDraft(draft);
  const { busy, problem, run } = useWork();
  return (
    <View style={styles.say}>
      <TextInput
        aria-label={label}
        placeholder={label}
        placeholderTextColor={color.muted}
        value={text}
        onChangeText={(text) => changeDraft(draft, { text })}
        multiline
        style={[kit.input, styles.input]}
      />
      <Problem>{problem}</Problem>
      <Button
        disabled={busy || !text.trim()}
        onPress={() =>
          run(async () => {
            await props.send(text.trim());
            dropDraft(draft);
          })
        }
      >
        {busy ? "Sending…" : props.submit}
      </Button>
    </View>
  );
}
export type Question = { title: string; text: string; label: string; isDanger?: boolean };
/** Asks before something that is hard to take back. A refusal stays on the sheet. */
export function Confirm(props: { ask: Question; run: () => Promise<unknown>; close: () => void }) {
  const { title, text, label, isDanger } = props.ask;
  const { busy, problem, run } = useWork();
  const [isDone, setDone] = useState(false);
  return (
    <Sheet title={title} close={props.close}>
      <View style={styles.confirm}>
        <Label>{text}</Label>
        <Problem>{problem}</Problem>
        <Button
          kind={isDanger ? "danger" : "main"}
          disabled={busy || isDone}
          onPress={() =>
            run(async () => {
              await props.run();
              setDone(true);
              props.close();
            })
          }
        >
          {busy ? "Working…" : label}
        </Button>
        <Button onPress={props.close}>Cancel</Button>
      </View>
    </Sheet>
  );
}
export const Section = ({ children }: { children: string }) => (
  <Label style={styles.section}>{children}</Label>
);
const styles = StyleSheet.create({
  remark: { gap: 6, padding: 12, borderRadius: 10, backgroundColor: color.bar },
  say: { gap: 8 },
  input: { minHeight: 76, maxHeight: 220, textAlignVertical: "top" },
  confirm: { gap: 12, paddingHorizontal: 16, paddingBottom: 12 },
  section: { fontWeight: "600", marginTop: 6 },
});
