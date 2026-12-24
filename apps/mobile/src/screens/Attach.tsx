import { useState, useSyncExternalStore } from "react";
import { Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { Attachment } from "../../../../packages/protocol";
import { attachmentLabel } from "../../../workbench/chat/attachments";
import { attachTo, changeDraft, draftOf, watchDrafts } from "../core/drafts";
import type { Session } from "../core/session";
import { files as picker } from "../platform/files";
import { kit, Label, press, Problem, Row, Sheet } from "../ui/kit";
import { color, TOUCH } from "../ui/theme";

export const useDraft = (key: string) => useSyncExternalStore(watchDrafts, () => draftOf(key));

/** Files as small pictures or by name. With `remove`, a tap takes one out. */
export function Files(props: { files: Attachment[]; remove?: (index: number) => void }) {
  if (!props.files.length) return null;
  return (
    <ScrollView horizontal contentContainerStyle={styles.files} keyboardShouldPersistTaps="handled">
      {props.files.map((file, i) => {
        const name = attachmentLabel(file);
        const content = (
          <>
            {!!file.image && <Image source={{ uri: file.image }} style={styles.image} alt="" />}
            <Label style={[kit.small, styles.name]} lines={1}>
              {name}
            </Label>
            {props.remove && <Label style={kit.small}>✕</Label>}
          </>
        );
        return props.remove ? (
          <Pressable
            key={i}
            role="button"
            aria-label={"Remove " + name}
            onPress={() => props.remove!(i)}
            style={press(styles.file)}
          >
            {content}
          </Pressable>
        ) : (
          <View key={i} style={styles.file}>
            {content}
          </View>
        );
      })}
    </ScrollView>
  );
}

/** What a draft has attached, with how far the copying is. */
export function DraftFiles({ draft }: { draft: string }) {
  const { files, copying, problem } = useDraft(draft);
  return (
    <>
      <Files
        files={files}
        remove={(index) => changeDraft(draft, { files: files.filter((_, i) => i !== index) })}
      />
      {copying !== undefined && (
        <View role="status">
          <Label style={kit.small}>{`Copying to the computer… ${Math.round(copying * 100)}%`}</Label>
        </View>
      )}
      <Problem>{problem}</Problem>
    </>
  );
}

export function AttachButton(props: {
  draft: string;
  session: Session;
  project: string;
  disabled?: boolean;
}) {
  const { draft, session, project } = props;
  const [asks, setAsks] = useState(false);
  const { copying } = useDraft(draft);
  const disabled = props.disabled || copying !== undefined;
  const { resizeImages } = session.preferencesOf(project);
  const from = (pick: () => ReturnType<typeof picker.files>) => () => {
    setAsks(false);
    void attachTo(draft, session, pick);
  };
  return (
    <>
      <Pressable
        role="button"
        aria-label="Attach files"
        aria-disabled={disabled}
        disabled={disabled}
        onPress={() => setAsks(true)}
        style={press([styles.plus, disabled && kit.disabled])}
      >
        <View style={styles.bar} />
        <View style={[styles.bar, styles.upright]} />
      </Pressable>
      {asks && (
        <Sheet title="Attach" close={() => setAsks(false)}>
          <Row title="Photos" onPress={from(() => picker.photos(resizeImages))} />
          <Row title="Take a photo" onPress={from(() => picker.camera(resizeImages))} />
          <Row title="Files" onPress={from(picker.files)} />
        </Sheet>
      )}
    </>
  );
}
const styles = StyleSheet.create({
  files: { gap: 8 },
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: TOUCH,
    maxWidth: 240,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: color.edge,
    backgroundColor: color.raised,
  },
  image: { width: 34, height: 34, borderRadius: 6 },
  name: { flexShrink: 1, color: color.fg },
  plus: {
    width: TOUCH,
    height: TOUCH,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: color.raised,
  },
  bar: { position: "absolute", width: 16, height: 2, borderRadius: 1, backgroundColor: color.fg },
  upright: { transform: [{ rotate: "90deg" }] },
});
