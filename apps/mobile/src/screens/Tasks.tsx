import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, View as Box } from "react-native";
import type { ScheduledTask, StepRun, TaskList, TaskRun } from "../../../../packages/tasks";
import { onOpened } from "../../../../packages/tasks/schedule";
import { runLabel, scheduleLabel, whenLabel } from "../../../workbench/tasks/model";
import { accessTitle } from "../core/modes";
import type { Phone } from "../core/phone";
import type { Session } from "../core/session";
import { isGoing, lastLabel, nextLabel, settingsIn } from "../core/tasks";
import { Button, Header, kit, Label, Problem, Row, Sheet, Toggle, useWork } from "../ui/kit";
import { useLoad, Waiting } from "../ui/load";
import { color } from "../ui/theme";
import { ComputerPage } from "./Place";
import { Confirm, Section } from "./Remarks";
import type { ScreenProps } from "./Threads";

const EVERY = 5000;
/** The tasks of a computer, read again every few seconds while the screen is open. */
function useTasks(session: Session) {
  const read = useLoad(session.computer.id, () => session.call("tasks"));
  const { problem, reload } = read;
  useEffect(() => {
    if (problem) return;
    const timer = setInterval(reload, EVERY);
    return () => clearInterval(timer);
  }, [!problem]);
  const { busy, problem: refused, run } = useWork();
  return {
    read,
    busy,
    problem: problem || refused,
    /** Does something with a task and shows what became of it. */
    act: (work: () => Promise<TaskList>) => () =>
      run(async () => {
        await work();
        reload();
      }),
  };
}

export const Tasks = ({ phone }: { phone: Phone }) => (
  <ComputerPage phone={phone} title="Scheduled tasks">
    {({ session, view }) => <List {...{ phone, session, view }} />}
  </ComputerPage>
);
function List({ phone, session, view }: ScreenProps) {
  const { read, busy, problem, act } = useTasks(session);
  const list = read.data;
  const now = Date.now();
  const host = session.computer.id;
  const nameOf = (project: string) => view.projects.find(({ id }) => id === project)?.name;
  if (!list) return <Waiting load={read} />;
  return (
    <>
      <ScrollView contentContainerStyle={styles.list}>
        <Toggle
          title="Pause all"
          detail="Nothing starts by itself while this is on. Tasks only run while W Code is open on the computer."
          value={list.paused}
          disabled={busy}
          onChange={(paused) => act(() => session.call("pauseTasks", paused))()}
        />
        <Box style={kit.caption}>
          <Problem>{problem}</Problem>
        </Box>
        {list.tasks.map((task) => (
          <Row
            key={task.id}
            title={task.name}
            detail={
              <>
                <Label style={kit.small} lines={1}>
                  {scheduleLabel(task.schedule, list.zone) +
                    (task.steps ? ` · ${task.steps.length + 1} steps` : "") +
                    " · " +
                    (nameOf(task.project) ?? "Closed project")}
                </Label>
                <Label style={kit.small} lines={1}>
                  {[nextLabel(task, list, now), lastLabel(task, now)].filter(Boolean).join(" · ")}
                </Label>
              </>
            }
            onPress={() => phone.go({ name: "task", host, id: task.id })}
          >
            {task.runs.some(isGoing) && <Label style={styles.going}>Running</Label>}
          </Row>
        ))}
        {!list.tasks.length && (
          <Label style={kit.empty}>
            No scheduled tasks. A task sends a prompt to an agent at the times you choose.
          </Label>
        )}
      </ScrollView>
      <Box style={styles.bottom}>
        <Button
          kind="main"
          disabled={!view.projects.length}
          onPress={() => phone.go({ name: "editTask", host })}
        >
          Add task
        </Button>
      </Box>
    </>
  );
}

export function Task({ phone, session, view, id }: ScreenProps & { id: string }) {
  const { read, busy, problem, act } = useTasks(session);
  const [menu, setMenu] = useState(false);
  const [removes, setRemoves] = useState(false);
  const list = read.data;
  const task = list?.tasks.find((item) => item.id === id);
  const host = session.computer.id;
  function open(thread: string) {
    // With no workbench open, nobody has told this phone about the thread a run made.
    if (!view.threads.some((item) => item.id === thread)) session.reload();
    phone.go({ name: "thread", host, id: thread });
  }
  return (
    <Box style={kit.body}>
      <Header
        title={task?.name ?? "Scheduled task"}
        detail={
          task && list && <Label style={kit.small}>{scheduleLabel(task.schedule, list.zone)}</Label>
        }
        back={phone.back}
      >
        {task && (
          <Button style={kit.quiet} onPress={() => setMenu(true)}>
            Menu
          </Button>
        )}
      </Header>
      {!list ? (
        <Waiting load={read} />
      ) : !task ? (
        <Label style={kit.empty}>This task was removed.</Label>
      ) : (
        <ScrollView contentContainerStyle={kit.page}>
          <Label style={kit.small}>{nextLabel(task, list, Date.now())}</Label>
          {task.schedule.kind !== "manual" && (
            <Toggle
              title="Run on its schedule"
              value={task.enabled}
              disabled={busy}
              onChange={(enabled) =>
                act(() => session.call("saveTask", { ...settingsIn(task), enabled }, id))()
              }
            />
          )}
          {task.runs.some(isGoing) ? (
            <Button kind="danger" disabled={busy} onPress={act(() => session.call("stopTask", id))}>
              Stop the run
            </Button>
          ) : (
            task.schedule.kind !== "webhook" &&
            !onOpened(task.schedule) && (
              <Button kind="main" disabled={busy} onPress={act(() => session.call("runTask", id))}>
                Run now
              </Button>
            )
          )}
          <Problem>{problem}</Problem>
          <Prompts task={task} />
          <Section>{task.runs.length ? "Recent runs" : "No runs yet"}</Section>
          <Box>
            {task.runs.map((run) => {
              const steps = "steps" in run ? run.steps : undefined;
              const thread = "thread" in run ? run.thread : undefined;
              return (
                <Box key={run.id}>
                  <Row
                    title={whenLabel(run.started, list.zone)}
                    detail={startOf(run) + runLabel(run)}
                    value={thread && !steps ? "Open" : undefined}
                    onPress={() => thread && !steps && open(thread)}
                  />
                  {steps?.map((step: StepRun, i) => (
                    <Row
                      key={i}
                      title={`Step ${step.step}`}
                      detail={[runLabel(step), step.question?.text].filter(Boolean).join("\n")}
                      value={step.thread && "Open"}
                      onPress={() => step.thread && open(step.thread)}
                    />
                  ))}
                </Box>
              );
            })}
          </Box>
        </ScrollView>
      )}
      {menu && task && (
        <Sheet title={task.name} close={() => setMenu(false)}>
          <Row title="Edit" onPress={() => phone.go({ name: "editTask", host, id })} />
          <Row
            title="Remove…"
            onPress={() => {
              setMenu(false);
              setRemoves(true);
            }}
          />
        </Sheet>
      )}
      {removes && task && (
        <Confirm
          ask={{
            title: `Remove ${task.name}?`,
            text: "Its schedule and its list of runs go. The threads the runs made stay.",
            label: "Remove task",
            isDanger: true,
          }}
          run={async () => {
            await session.call("removeTask", id);
            phone.back();
          }}
          close={() => setRemoves(false)}
        />
      )}
    </Box>
  );
}
/** What started a run, unless it was the clock. */
const startOf = ({ about, slot, webhook }: TaskRun) =>
  about ? about + ". " : slot !== undefined ? "" : webhook ? "On webhook. " : "Run by hand. ";
/** What the agent of each step, or the user, is asked. */
function Prompts({ task }: { task: ScheduledTask }) {
  const steps = [task, ...(task.steps ?? [])];
  return steps.map((step, i) => (
    <Box key={i} style={styles.prompt}>
      <Label style={kit.small}>
        {[
          steps.length > 1 && `Step ${i + 1}`,
          ...("ask" in step
            ? ["Question for you"]
            : [step.model || "CLI default", accessTitle(step.access)]),
        ]
          .filter(Boolean)
          .join(" · ")}
      </Label>
      <Label>{"ask" in step ? step.ask : step.prompt}</Label>
    </Box>
  ));
}
const styles = StyleSheet.create({
  list: { paddingBottom: 16, width: "100%", maxWidth: 760, alignSelf: "center" },
  going: { color: color.blue, fontSize: 13 },
  bottom: { padding: 12, width: "100%", maxWidth: 760, alignSelf: "center" },
  prompt: { gap: 6, padding: 12, borderRadius: 10, backgroundColor: color.bar },
});
