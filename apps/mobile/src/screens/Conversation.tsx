import { useEffect, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  TextInput,
  View as Box,
} from "react-native";
import { isClosed } from "../../../workbench/app/state";
import { modelName } from "../../../workbench/chat/models";
import { queueNotice } from "../../../workbench/chat/queue";
import { changeDraft, draftOf, dropDraft } from "../core/drafts";
import { ownText } from "../core/files";
import { accessTitle } from "../core/modes";
import { Button, Header, kit, Label, Problem, useWork } from "../ui/kit";
import { color } from "../ui/theme";
import { AttachButton, DraftFiles, Files, useDraft } from "./Attach";
import { Message } from "./Message";
import { Request } from "./Request";
import type { ScreenProps } from "./Threads";
import { ThreadSheet } from "./ThreadSheet";

export function Conversation(props: ScreenProps & { id: string; message?: number }) {
  const { phone, session, view, id, message: target } = props;
  const thread = view.threads.find((item) => item.id === id);
  const { text, files, copying } = useDraft(id);
  const { busy: isSending, problem, run } = useWork();
  const [menu, setMenu] = useState(false);
  const list = useRef<FlatList>(null);
  const count = thread?.messages.length ?? 0;
  // A thread opened from a search starts at the message that matched.
  useEffect(() => {
    if (target !== undefined && target < count)
      list.current?.scrollToIndex({ index: count - 1 - target, viewPosition: 0.5, animated: false });
  }, [target, !count]);
  if (!thread)
    return (
      <Box style={kit.body}>
        <Header title="Thread" back={phone.back} />
        <Label style={kit.empty}>
          {view.info ? "This thread is no longer on the computer." : view.problem || "Connecting…"}
        </Label>
      </Box>
    );
  const host = session.computer.id;
  const doing = view.busy[id];
  const [request] = view.requests[id] ?? [];
  const isReady = view.phase === "ready";
  const queue = thread.queue ?? [];
  const newest = thread.messages.map((message, i) => ({ message, i })).reverse();
  const isEmpty = !text.trim() && !files.length;
  const send = () =>
    run(async () => {
      if (isEmpty) return;
      dropDraft(id);
      try {
        await session.send(id, text, files);
      } catch (error) {
        // Unless something new was typed in the meantime.
        const now = draftOf(id);
        if (!now.text && !now.files.length) changeDraft(id, { text, files });
        throw error;
      }
    });
  return (
    <KeyboardAvoidingView style={kit.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Header
        title={thread.title}
        back={phone.back}
        detail={
          <Label style={kit.small} lines={1}>
            {modelName(thread, view.models) + " · " + accessTitle(thread.access)}
          </Label>
        }
      >
        <Button style={kit.quiet} onPress={() => setMenu(true)}>
          Menu
        </Button>
      </Header>
      <FlatList
        ref={list}
        inverted
        data={newest}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          // Rows between here and there have no height yet. Going near draws them.
          list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
          setTimeout(
            () => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false }),
            50,
          );
        }}
        keyExtractor={({ message, i }) => (message.turnId ?? i) + message.role}
        renderItem={({ item: { message, i } }) => (
          <Message
            message={message}
            isFound={i === target}
            activity={message === newest[0].message ? doing : undefined}
          />
        )}
        contentContainerStyle={styles.messages}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      />
      {request && (
        <Request
          key={request.id}
          request={request}
          answer={(reply) => session.respond(id, request.id, reply)}
          stop={() => session.stop(id)}
        />
      )}
      {queue.length > 0 && (
        <Box style={styles.queue}>
          <Label style={kit.small}>
            {doing ? "Sent when this turn ends" : queueNotice(thread.messages)}
          </Label>
          {queue.map((item) => (
            <Box key={item.id} style={styles.queued}>
              <Box style={styles.queuedText}>
                <Files files={item.attachments ?? []} />
                <Label lines={2}>{ownText(item.text, item.attachments ?? [])}</Label>
              </Box>
              <Button style={kit.quiet} onPress={() => session.unqueue(id, item.id)}>
                Remove
              </Button>
            </Box>
          ))}
          {!doing && (
            <Button disabled={!isReady || isSending} onPress={() => run(() => session.resumeQueue(id))}>
              Send now
            </Button>
          )}
        </Box>
      )}
      <Box style={styles.composer}>
        <Problem>{problem || (isReady ? "" : view.problem)}</Problem>
        {isClosed(thread) ? (
          thread.movedTo ? (
            <Label style={kit.small}>This thread moved to another computer.</Label>
          ) : (
            <Button
              disabled={!isReady}
              onPress={() => session.place(id, { settled: false, settledAt: undefined })}
            >
              Reopen this thread
            </Button>
          )
        ) : (
          <>
            <DraftFiles draft={id} />
            <Box style={styles.line}>
              <AttachButton draft={id} session={session} project={thread.project} disabled={!isReady} />
              <TextInput
                aria-label="Message"
                placeholder={doing ? "Add a message…" : "Ask for something…"}
                placeholderTextColor={color.muted}
                value={text}
                onChangeText={(text) => changeDraft(id, { text })}
                multiline
                style={[kit.input, styles.input]}
              />
              {doing && isEmpty ? (
                <Button
                  kind="danger"
                  disabled={!isReady || isSending}
                  onPress={() => run(() => session.stop(id))}
                >
                  Stop
                </Button>
              ) : (
                <Button
                  kind="main"
                  disabled={!isReady || isSending || isEmpty || copying !== undefined}
                  onPress={send}
                >
                  Send
                </Button>
              )}
            </Box>
          </>
        )}
      </Box>
      {menu && (
        <ThreadSheet
          session={session}
          thread={thread}
          busy={doing}
          place={(edit) => session.place(id, edit)}
          close={() => setMenu(false)}
          open={[{ title: "Changes", run: () => phone.go({ name: "changes", host, id }) }]}
        />
      )}
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  messages: { paddingVertical: 12 },
  queue: { paddingHorizontal: 16, paddingVertical: 8, gap: 6, backgroundColor: color.bar },
  queued: { flexDirection: "row", alignItems: "center", gap: 8 },
  queuedText: { flex: 1, gap: 4 },
  composer: { padding: 12, gap: 8, backgroundColor: color.bar },
  line: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, maxHeight: 160 },
});
