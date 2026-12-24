import { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View as Box,
} from "react-native";
import { accountId, refOf } from "../../../../packages/agents/accounts";
import { findModel } from "../../../../packages/agents/modelOptions";
import { firstModel } from "../../../../packages/agents/ownModels";
import { heldAccess } from "../../../../packages/agents/providers";
import { effortLabel, effortsOf, modelsOf, threadEffort } from "../../../workbench/chat/models";
import { accessChoices, agentChoices } from "../core/modes";
import type { Draft } from "../core/session";
import { Button, Header, kit, Pick, Problem, useWork } from "../ui/kit";
import { color } from "../ui/theme";
import type { ScreenProps } from "./Threads";

export function NewThread({ phone, session, view }: ScreenProps) {
  const newest = [...view.threads].sort((a, b) => b.updated - a.updated)[0];
  const [choice, setChoice] = useState<Omit<Draft, "text">>(() =>
    session.fresh(
      view.projects.some(({ id }) => id === newest?.project) ? newest.project : view.projects[0].id,
    ),
  );
  const [text, setText] = useState("");
  const { busy, problem, run } = useWork();
  const { provider, access } = choice;
  const all = modelsOf(view.models, choice);
  const chosen = findModel(all, choice.model);
  const model = chosen ?? firstModel(all) ?? all[0];
  const models = all.filter((item) => !item.hidden || item === model);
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
          onChangeText={setText}
          multiline
          autoFocus
          style={[kit.input, styles.input]}
        />
        <Box style={styles.picks}>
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
          disabled={busy || !text.trim() || view.phase !== "ready"}
          onPress={() =>
            run(async () => {
              const picked = chosen ? choice.model : model.id;
              const id = await session.start({ ...choice, model: picked, effort, text: text.trim() });
              phone.swap({ name: "thread", id });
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
