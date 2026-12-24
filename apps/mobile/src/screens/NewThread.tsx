import { useState, useSyncExternalStore } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View as Box,
} from "react-native";
import { accountId, refOf } from "../../../../packages/agents/accounts";
import { heldAccess } from "../../../../packages/agents/providers";
import { effortLabel, effortsOf, modelsOf, threadEffort } from "../../../workbench/chat/models";
import { changeDraft, dropDraft } from "../core/drafts";
import { accessChoices, agentChoices } from "../core/modes";
import type { Phone } from "../core/phone";
import type { Draft } from "../core/session";
import { Button, Header, kit, Label, Pick, Problem, useWork } from "../ui/kit";
import { color } from "../ui/theme";
import { AttachButton, DraftFiles, useDraft } from "./Attach";
import type { ScreenProps } from "./Threads";

/** Starts on the computer the list shows, or on the one that was used last. */
export function NewThread({ phone }: { phone: Phone }) {
  const { only } = useSyncExternalStore(phone.watch, phone.get);
  const open = useSyncExternalStore(phone.all.watch, phone.all.get);
  const usable = open.filter(({ view }) => view.info && view.projects.length);
  const latest = ({ view }: (typeof open)[number]) =>
    Math.max(0, ...view.threads.map(({ updated }) => updated));
  const [picked, setPicked] = useState(
    () => only ?? [...usable].sort((a, b) => latest(b) - latest(a))[0]?.session.computer.id,
  );
  const now = usable.find(({ session }) => session.computer.id === picked) ?? usable[0];
  if (!now)
    return (
      <Box style={kit.body}>
        <Header title="New thread" back={phone.back} />
        <Label style={kit.empty}>No computer with a project is connected.</Label>
      </Box>
    );
  const computers = usable.map(({ session: { computer } }) => ({
    value: computer.id,
    title: computer.label,
  }));
  return (
    <Compose
      key={now.session.computer.id}
      phone={phone}
      {...now}
      computers={computers}
      pick={setPicked}
    />
  );
}
type ComposeProps = ScreenProps & {
  computers: { value: string; title: string }[];
  pick: (computer: string) => void;
};
function Compose({ phone, session, view, computers, pick }: ComposeProps) {
  const newest = [...view.threads].sort((a, b) => b.updated - a.updated)[0];
  const [choice, setChoice] = useState<Omit<Draft, "text">>(() =>
    session.fresh(
      view.projects.some(({ id }) => id === newest?.project) ? newest.project : view.projects[0].id,
    ),
  );
  // The files are on this computer, so another one gets a draft of its own.
  const draft = "new/" + session.computer.id;
  const { text, files, copying } = useDraft(draft);
  const { busy, problem, run } = useWork();
  const { provider, access } = choice;
  const models = modelsOf(view.models, choice);
  const model = models.find(({ id }) => id === choice.model) ?? models[0];
  const effort = threadEffort(model, choice.effort);
  const change = (part: Partial<typeof choice>) => setChoice({ ...choice, ...part });
  return (
    <KeyboardAvoidingView style={kit.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Header title="New thread" back={phone.back} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
        <TextInput
          aria-label="Message"
          placeholder="What should the agent do?"
          placeholderTextColor={color.muted}
          value={text}
          onChangeText={(text) => changeDraft(draft, { text })}
          multiline
          autoFocus
          style={[kit.input, styles.input]}
        />
        <DraftFiles draft={draft} />
        <AttachButton
          draft={draft}
          session={session}
          project={choice.project}
          disabled={view.phase !== "ready"}
        />
        <Box style={styles.picks}>
          {computers.length > 1 && (
            <Pick
              title="Computer"
              value={session.computer.id}
              choices={computers}
              onPick={(id) => {
                // What was typed goes along.
                if (text) changeDraft("new/" + id, { text });
                pick(id);
              }}
            />
          )}
          <Pick
            title="Project"
            value={choice.project}
            choices={view.projects.map(({ id, name, root }) => ({
              value: id,
              title: name,
              detail: root,
            }))}
            onPick={(project) => setChoice(session.fresh(project))}
          />
          <Pick
            title="Agent"
            value={accountId(choice)}
            choices={view.info ? agentChoices(view.info) : []}
            onPick={(id) => {
              const account = view.info?.accounts?.find((item) => item.id === id);
              if (!account) return;
              const { provider } = account;
              const held = heldAccess(provider, access);
              const ref = { account: undefined, ...refOf(account) };
              change({ ...ref, access: held, model: "", effort: undefined });
            }}
          />
          <Pick
            title="Model"
            value={model.id}
            choices={models.map(({ id, name }) => ({ value: id, title: name }))}
            onPick={(model) => change({ model })}
          />
          {effort && (
            <Pick
              title="Reasoning"
              value={effort}
              choices={effortsOf(model).map(({ id }) => ({ value: id, title: effortLabel(id) }))}
              onPick={(effort) => change({ effort })}
            />
          )}
          <Pick
            title="Permissions"
            value={access}
            choices={accessChoices(provider)}
            onPick={(access) => change({ access })}
          />
        </Box>
        <Problem>{problem || view.problem}</Problem>
        <Button
          kind="main"
          disabled={
            busy || copying !== undefined || (!text.trim() && !files.length) || view.phase !== "ready"
          }
          onPress={() =>
            run(async () => {
              const id = await session.start({ ...choice, model: model.id, effort, text, files });
              for (const { value } of computers) dropDraft("new/" + value);
              phone.swap({ name: "thread", host: session.computer.id, id });
            })
          }
        >
          {busy ? "Starting…" : "Start"}
        </Button>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  page: { padding: 16, gap: 14, width: "100%", maxWidth: 640, alignSelf: "center" },
  input: { minHeight: 120, textAlignVertical: "top" },
  picks: { borderRadius: 12, backgroundColor: color.bar, overflow: "hidden" },
});
