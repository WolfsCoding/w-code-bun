import { useState } from "react";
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
import { accessTitle } from "../core/modes";
import { Button, Header, kit, Label, Problem, useWork } from "../ui/kit";
import { color } from "../ui/theme";
import { Message } from "./Message";
import { Request } from "./Request";
import type { ScreenProps } from "./Threads";

/** What was typed and not sent, for as long as the app runs. */
const drafts = new Map<string, string>();

export function Conversation({ phone, session, view, id }: ScreenProps & { id: string }) {
  const thread = view.threads.find((item) => item.id === id);
  const [text, setText] = useState(drafts.get(id) ?? "");
  const { busy: isSending, problem, run } = useWork();
  function write(text: string) {
    setText(text);
    drafts.set(id, text);
  }
  if (!thread)
    return (
      <Box style={kit.body}>
        <Header title="Thread" back={phone.back} />
        <Label style={styles.empty}>
          {view.info ? "This thread is no longer on the computer." : view.problem || "Connecting…"}
        </Label>
      </Box>
    );
  const doing = view.busy[id];
  const [request] = view.requests[id] ?? [];
  const isReady = view.phase === "ready";
  const queue = thread.queue ?? [];
  const newest = thread.messages.map((message, i) => ({ message, i })).reverse();
  const send = () =>
    run(async () => {
      const message = text.trim();
      if (!message) return;
      write("");
      try {
        await session.send(id, message);
      } catch (error) {
        // Unless something new was typed in the meantime.
        if (!drafts.get(id)) write(message);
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
        <Button style={styles.quiet} onPress={() => phone.go({ name: "changes", id })}>
          Changes
        </Button>
      </Header>
      <FlatList
        inverted
        data={newest}
        keyExtractor={({ message, i }) => (message.turnId ?? i) + message.role}
        renderItem={({ item: { message } }) => (
          <Message message={message} activity={message === newest[0].message ? doing : undefined} />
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
        />
      )}
      {queue.length > 0 && (
        <Box style={styles.queue}>
          <Label style={kit.small}>
            {doing ? "Sent when this turn ends" : queueNotice(thread.messages)}
          </Label>
          {queue.map((item) => (
            <Box key={item.id} style={styles.queued}>
              <Label lines={2} style={styles.queuedText}>
                {item.text}
              </Label>
              <Button style={styles.quiet} onPress={() => session.unqueue(id, item.id)}>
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
            <Button disabled={!isReady} onPress={() => session.reopen(id)}>
              Reopen this thread
            </Button>
          )
        ) : (
          <Box style={styles.line}>
            <TextInput
              aria-label="Message"
              placeholder={doing ? "Add a message…" : "Ask for something…"}
              placeholderTextColor={color.muted}
              value={text}
              onChangeText={write}
              multiline
              style={[kit.input, styles.input]}
            />
            {doing && !text.trim() ? (
              <Button
                kind="danger"
                disabled={!isReady || isSending}
                onPress={() => run(() => session.stop(id))}
              >
                Stop
              </Button>
            ) : (
              <Button kind="main" disabled={!isReady || isSending || !text.trim()} onPress={send}>
                Send
              </Button>
            )}
          </Box>
        )}
      </Box>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  quiet: { backgroundColor: "transparent", paddingHorizontal: 10 },
  messages: { paddingVertical: 12 },
  empty: { color: color.muted, padding: 24, textAlign: "center" },
  queue: { paddingHorizontal: 16, paddingVertical: 8, gap: 6, backgroundColor: color.bar },
  queued: { flexDirection: "row", alignItems: "center", gap: 8 },
  queuedText: { flex: 1 },
  composer: { padding: 12, gap: 8, backgroundColor: color.bar },
  line: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, maxHeight: 160 },
});
