import { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View as Box,
} from "react-native";
import {
  effortLabel,
  effortsOf,
  modelsOf,
  names,
  providers,
  threadEffort,
} from "../../../workbench/chat/models";
import { accessChoices } from "../core/modes";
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
  const models = modelsOf(view.models, provider);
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
            value={provider}
            choices={providers.map((value) => ({
              value,
              title: names[value],
              detail: view.info?.providers[value] ? undefined : "Not found on this computer",
            }))}
            onPick={(provider) => change({ provider, model: "", effort: undefined })}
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
              const id = await session.start({ ...choice, model: model.id, effort, text: text.trim() });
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
