import { useCallback, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  TextInput,
  View as Box,
} from "react-native";
import { isClosed } from "@w-code/web/app/state";
import { issueName, issueRef } from "@w-code/issues/types";
import { pullRef } from "@w-code/pulls/model";
import { modelName } from "@w-code/web/chat/models";
import { queueNotice } from "@w-code/web/chat/queue";
import { fileLink } from "@w-code/web/chat/reply/paths";
import { changeDraft, draftOf, dropDraft } from "../core/drafts";
import { ownText } from "../core/files";
import { accessTitle } from "../core/modes";
import { Button, Header, kit, Label, Problem, useWork } from "../ui/kit";
import { useStart } from "../ui/load";
import { FileLinks } from "../ui/Markdown";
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
  const [showAll, setShowAll] = useState(false);
  const newest = (thread?.messages ?? []).map((message, i) => ({ message, i })).reverse();
  // A thread opened from a search starts at the message that matched.
  const at = newest.findIndex(({ i }) => i === target);
  const start = useStart<(typeof newest)[number]>(at < 0 ? undefined : at, newest.length > 0);
  const root = thread && session.rootOf(thread);
  const fileLinks = useCallback(
    (href: string) => {
      const { path, line } = (root && fileLink(href, root)) || {};
      if (path) return () => phone.go({ name: "file", host: session.computer.id, id, path, line });
    },
    [phone, session, id, root],
  );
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
  const visible = queue.length > 3 && !showAll ? queue.slice(0, 2) : queue;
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
        {...start}
        inverted
        data={newest}
        ListHeaderComponent={
          queue.length ? (
            <Box style={styles.queue}>
              {visible.map((item) => {
                const text = ownText(item.text, item.attachments ?? []);
                return (
                  <Box key={item.id} style={styles.queued}>
                    <Box style={styles.queuedText}>
                      <Files files={item.attachments ?? []} />
                      {!!text && <Label style={styles.muted}>{text}</Label>}
                    </Box>
                    <Button style={kit.quiet} onPress={() => session.unqueue(id, item.id)}>
                      Remove
                    </Button>
                  </Box>
                );
              })}
              {queue.length > 3 && (
                <Button style={kit.quiet} onPress={() => setShowAll(!showAll)}>
                  {showAll ? "Show fewer" : `Show all ${queue.length} queued`}
                </Button>
              )}
              {!doing && (
                <>
                  <Label style={kit.small}>{queueNotice(thread.messages)}</Label>
                  <Button
                    disabled={!isReady || isSending}
                    onPress={() => run(() => session.resumeQueue(id))}
                  >
                    Send now
                  </Button>
                </>
              )}
            </Box>
          ) : undefined
        }
        keyExtractor={({ message, i }) => (message.turnId ?? i) + message.role}
        renderItem={({ item: { message, i } }) => (
          <FileLinks value={fileLinks}>
            <Message
              message={message}
              wholeMessages={session.wholeMessages}
              isFound={i === target}
              activity={message === newest[0].message ? doing : undefined}
            />
          </FileLinks>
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
          keep={(answer) =>
            changeDraft(id, { text: [text.trimEnd(), answer].filter(Boolean).join("\n\n") })
          }
        />
      )}
      <Box style={styles.composer}>
        <Problem>{problem || (isReady ? "" : view.problem)}</Problem>
        {thread.settled || isClosed(thread) ? (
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
          open={[
            { title: "Changes", run: () => phone.go({ name: "changes", host, id }) },
            { title: "Files", run: () => phone.go({ name: "files", host, id, path: "" }) },
            ...(view.info?.terminalProfiles?.length
              ? [{ title: "Terminal", run: () => phone.go({ name: "shells", host, id }) }]
              : []),
            ...(view.info?.browser
              ? [{ title: "Browser", run: () => phone.go({ name: "browser", host, id }) }]
              : []),
            ...(thread.pullRequests ?? []).map((link) => ({
              title: `Pull request #${link.number}: ${link.title}`,
              run: () => phone.go({ name: "pull", host, project: thread.project, ref: pullRef(link) }),
            })),
            ...(thread.issues ?? []).map((link) => ({
              title: `Issue ${issueName(link)}: ${link.title}`,
              run: () => phone.go({ name: "issue", host, project: thread.project, ref: issueRef(link) }),
            })),
          ]}
        />
      )}
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  messages: { paddingVertical: 12 },
  queue: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 12,
    alignItems: "flex-end",
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
  },
  queued: { width: "100%", alignItems: "flex-end", gap: 4 },
  queuedText: {
    maxWidth: "80%",
    gap: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.inputEdge,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  muted: { color: color.muted },
  composer: { padding: 12, gap: 8, backgroundColor: color.bar },
  line: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, maxHeight: 160 },
});
