import { useState } from "react";
import { ScrollView, StyleSheet, TextInput, View as Box } from "react-native";
import { accountId, refOf } from "../../../../packages/agents/accounts";
import { heldAccess } from "../../../../packages/agents/providers";
import {
  maxTaskName,
  maxTaskPrompt,
  type TaskList,
  type TaskSettings,
} from "../../../../packages/tasks";
import { onOpened } from "../../../../packages/tasks/schedule";
import { modelsOf } from "../../../workbench/chat/models";
import {
  draftOf,
  newDraft,
  settingsOf,
  taskDefaults,
  weekdays,
  type Draft,
} from "../../../workbench/tasks/model";
import { accessChoices, agentChoices } from "../core/modes";
import { dayText, readDay, readTime, settingsIn, timeText } from "../core/tasks";
import { Button, Field, Header, kit, Label, Pick, Problem, useWork, type Choice } from "../ui/kit";
import { useLoad, Waiting } from "../ui/load";
import { color } from "../ui/theme";
import type { ScreenProps } from "./Threads";

type Kind = Draft["kind"];
const kinds: Choice<Kind>[] = [
  { value: "daily", title: "Every day" },
  { value: "weekly", title: "On chosen days" },
  { value: "interval", title: "At an interval" },
  { value: "once", title: "Once" },
];
/** Offered where a task has it already, and by hand for every workflow. */
const others: Choice<Kind>[] = [
  { value: "manual", title: "Only by hand" },
  { value: "webhook", title: "On webhook" },
  { value: "issues", title: "On new issues" },
  { value: "pulls", title: "On new pull requests" },
];

/** Changes a task, or makes a new one. Webhooks and the steps of a workflow are made on the computer. */
export function EditTask(props: ScreenProps & { id?: string }) {
  const { phone, session, id } = props;
  const read = useLoad(session.computer.id, () => session.call("tasks"));
  const task = read.data?.tasks.find((item) => item.id === id);
  return (
    <Box style={kit.body}>
      <Header title={id ? "Edit task" : "New task"} back={phone.back} />
      {!read.data ? (
        <Waiting load={read} />
      ) : id && !task ? (
        <Label style={kit.empty}>This task was removed.</Label>
      ) : (
        <Form {...props} list={read.data} task={task && settingsIn(task)} />
      )}
    </Box>
  );
}
type FormProps = ScreenProps & { id?: string; list: TaskList; task?: TaskSettings };
function Form({ phone, session, view, id, list, task }: FormProps) {
  const { zone } = list;
  const saved = task?.schedule.kind;
  const [draft, setDraft] = useState<Draft>(() => {
    if (task) return draftOf(task, Date.now(), zone);
    const newest = [...view.threads].sort((a, b) => b.updated - a.updated)[0];
    return newDraft(defaultsIn(newest?.project ?? view.projects[0].id), Date.now(), zone);
  });
  const [time, setTime] = useState(timeText(draft.time));
  const [day, setDay] = useState(dayText(draft.date));
  // A new task takes its project's agent and permissions until the user picks others.
  const [follows, setFollows] = useState(!task);
  const { busy, problem, run } = useWork();
  function defaultsIn(project: string) {
    const known = view.projects.some(({ id }) => id === project) ? project : view.projects[0].id;
    const last = session.fresh(known);
    return taskDefaults(known, session.preferencesOf(known), last);
  }
  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const pick = (part: Partial<Draft>) => {
    setFollows(false);
    change(part);
  };
  const { provider, access, model, kind, steps } = draft;
  const names = modelsOf(view.models, draft).map(({ id, name }) => ({ value: id, title: name }));
  const models = [
    { value: "", title: "CLI default" },
    ...(model && !names.some(({ value }) => value === model) ? [{ value: model, title: model }] : []),
    ...names,
  ];
  // Such a run has the agent of the thread it goes on in.
  const continued = draft.thread ? view.threads.find((item) => item.id === draft.thread) : undefined;
  const save = () =>
    run(async () => {
      const hour = readTime(time);
      const date = readDay(day);
      if (kind !== "interval" && !hour) throw Error("Enter the time with 24 hours, such as 09:00.");
      if (kind === "once" && !date) throw Error("Enter the day as year, month and day: 2027-01-31.");
      const all = { ...draft, time: hour ?? draft.time, date: date ?? draft.date };
      const settings = settingsOf(all, zone);
      if (typeof settings === "string") throw Error(settings);
      await session.call("saveTask", settings, id);
      phone.back();
    });
  return (
    <ScrollView contentContainerStyle={kit.page} keyboardShouldPersistTaps="handled">
      <Field
        label="Name"
        value={draft.name}
        maxLength={maxTaskName}
        onChangeText={(name) => change({ name })}
      />
      <Box style={kit.field}>
        <Label style={kit.small}>{steps ? "Prompt of step 1" : "Prompt"}</Label>
        <TextInput
          aria-label="Prompt"
          placeholder="What the agent should do on every run"
          placeholderTextColor={color.muted}
          value={draft.prompt}
          maxLength={maxTaskPrompt}
          onChangeText={(prompt) => change({ prompt })}
          multiline
          style={[kit.input, styles.prompt]}
        />
      </Box>
      <Box style={styles.picks}>
        <Pick
          title="When"
          value={kind}
          choices={[
            ...kinds,
            ...others.filter(({ value }) => value === saved || (value === "manual" && steps)),
          ]}
          onPick={(kind) => change({ kind })}
        />
      </Box>
      {kind === "interval" && (
        <Box style={styles.line}>
          <Box style={styles.half}>
            <Field
              label="Every"
              value={draft.every}
              inputMode="numeric"
              onChangeText={(every) => change({ every })}
            />
          </Box>
          <Button
            style={styles.half}
            onPress={() => change({ unit: draft.unit === "hours" ? "minutes" : "hours" })}
          >
            {draft.unit === "hours" ? "Hours" : "Minutes"}
          </Button>
        </Box>
      )}
      {kind === "weekly" && (
        <Box style={styles.days}>
          {weekdays().map((name, i) => (
            <Button
              key={name}
              kind={draft.days.includes(i) ? "main" : "plain"}
              style={styles.day}
              onPress={() =>
                change({
                  days: draft.days.includes(i)
                    ? draft.days.filter((day) => day !== i)
                    : [...draft.days, i].sort((a, b) => a - b),
                })
              }
            >
              {name}
            </Button>
          ))}
        </Box>
      )}
      {(kind === "once" || kind === "daily" || kind === "weekly") && (
        <Box style={styles.line}>
          {kind === "once" && (
            <Box style={styles.half}>
              <Field label="Day" value={day} onChangeText={setDay} />
            </Box>
          )}
          <Box style={styles.half}>
            <Field label={`Time (${zone})`} value={time} onChangeText={setTime} />
          </Box>
        </Box>
      )}
      {(kind === "webhook" || onOpened(draft) || steps) && (
        <Label style={kit.small}>
          {steps
            ? "The other steps can only be changed on the computer."
            : "Its rules can only be changed on the computer."}
        </Label>
      )}
      {draft.thread ? (
        <Label style={kit.small}>
          {`Every run goes on in “${continued?.title ?? "a thread"}”, with the agent of that thread.`}
        </Label>
      ) : (
        <Box style={styles.picks}>
          <Pick
            title="Project"
            value={draft.project}
            choices={view.projects.map(({ id, name, root }) => ({
              ...{ value: id, title: name },
              detail: root,
            }))}
            onPick={(project) => change({ ...(follows && defaultsIn(project)), project })}
          />
          <Pick
            title="Agent"
            value={accountId(draft)}
            choices={view.info ? agentChoices(view.info) : []}
            onPick={(id) => {
              const account = view.info?.accounts?.find((item) => item.id === id);
              if (!account) return;
              const held = heldAccess(account.provider, access);
              pick({ account: undefined, ...refOf(account), access: held, model: "" });
            }}
          />
          <Pick title="Model" value={model} choices={models} onPick={(model) => pick({ model })} />
          <Pick
            title="Permissions"
            value={access}
            choices={accessChoices(provider)}
            onPick={(access) => pick({ access })}
          />
        </Box>
      )}
      {access === "full-access" && (
        <Label style={styles.warning}>
          Full access runs commands and changes files without asking, and nobody watches when a run
          starts. Only use it for a prompt you would run unattended.
        </Label>
      )}
      <Problem>{problem}</Problem>
      <Button kind="main" disabled={busy || view.phase !== "ready"} onPress={save}>
        {busy ? "Saving…" : id ? "Save task" : "Add task"}
      </Button>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  prompt: { minHeight: 110, maxHeight: 260, textAlignVertical: "top" },
  picks: { borderRadius: 12, backgroundColor: color.bar, overflow: "hidden" },
  line: { flexDirection: "row", gap: 12, alignItems: "flex-end" },
  half: { flex: 1 },
  days: { flexDirection: "row", gap: 6 },
  day: { flex: 1, paddingHorizontal: 0 },
  warning: { color: color.warning, fontSize: 14, lineHeight: 20 },
});
