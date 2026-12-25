import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { snoozeForever, snoozeOptions } from "../../../../packages/preferences/snooze";
import type { Thread } from "../../../../packages/protocol";
import { placement, type Edit } from "../../../workbench/threadbar/model";
import { needsYou } from "../core/list";
import type { Session } from "../core/session";
import { Button, Field, Row, Sheet } from "../ui/kit";

export const clock = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const isAsleep = ({ snoozedUntil }: Thread) => (snoozedUntil ?? 0) > Date.now();
/** The two things a thread list is mostly for. A working thread cannot be put away. */
export function mainAction(thread: Thread, busy?: string): { title: string; edit: Edit } | undefined {
  if (thread.settled || thread.archivedAt)
    return { title: "Reopen", edit: placement("Active", Date.now()) };
  if (!busy) return { title: "Settle", edit: placement("Settled", Date.now()) };
}

export type Place = (edit: Edit, done: string) => void;
type Props = {
  session: Session;
  thread: Thread;
  busy?: string;
  /** Changes the thread. `done` says what happened, for the notice with Undo. */
  place: Place;
  close: () => void;
  start?: "snooze";
  /** Further things to open, above the ones every list offers. */
  open?: { title: string; run: () => void }[];
};

/** What can be done with a thread, for a long press in the list and the menu of its screen. */
export function ThreadSheet({ session, thread, busy, place, close, start, open = [] }: Props) {
  const [step, setStep] = useState<"menu" | "snooze" | "rename">(start ?? "menu");
  const [title, setTitle] = useState(thread.title);
  const act = (edit: Edit, done: string) => () => {
    close();
    place(edit, done);
  };
  if (step === "snooze") {
    const presets = session.preferencesOf(thread.project).snoozePresets;
    const times = [
      ...snoozeOptions(new Date(), presets, clock),
      ["Until I wake it", snoozeForever] as [string, number],
    ];
    return (
      <Sheet title="Snooze" close={close}>
        {times.map(([label, snoozedUntil]) => (
          <Row
            key={label}
            title={label}
            value={
              snoozedUntil === snoozeForever
                ? undefined
                : new Date(snoozedUntil).toLocaleDateString([], { weekday: "short" }) +
                  ", " +
                  clock(snoozedUntil)
            }
            onPress={act({ snoozedUntil }, "Snoozed")}
          />
        ))}
      </Sheet>
    );
  }
  if (step === "rename")
    return (
      <Sheet title="Rename thread" close={close}>
        <View style={styles.rename}>
          <Field label="Title" value={title} onChangeText={setTitle} autoFocus />
          <Button kind="main" disabled={!title.trim()} onPress={act({ title: title.trim() }, "Renamed")}>
            Rename
          </Button>
        </View>
      </Sheet>
    );
  const main = mainAction(thread, busy);
  const isAway = thread.settled || !!thread.archivedAt;
  return (
    <Sheet title={thread.title} close={close}>
      {open.map(({ title, run }) => (
        <Row
          key={title}
          title={title}
          onPress={() => {
            close();
            run();
          }}
        />
      ))}
      {main && !thread.movedTo && (
        <Row
          title={main.title}
          onPress={act(main.edit, main.title === "Settle" ? "Settled" : "Reopened")}
        />
      )}
      {!isAway &&
        (isAsleep(thread) ? (
          <Row title="Wake" onPress={act({ snoozedUntil: undefined }, "Woken")} />
        ) : (
          !needsYou(busy) && <Row title="Snooze…" onPress={() => setStep("snooze")} />
        ))}
      {!isAway && (
        <Row
          title={thread.pinned ? "Unpin" : "Pin"}
          onPress={act(
            { pinned: !thread.pinned, order: undefined },
            thread.pinned ? "Unpinned" : "Pinned",
          )}
        />
      )}
      <Row title="Rename…" onPress={() => setStep("rename")} />
      {!busy && !thread.archivedAt && (
        <Row title="Archive" onPress={act(placement("Archived", Date.now()), "Archived")} />
      )}
    </Sheet>
  );
}
const styles = StyleSheet.create({ rename: { paddingHorizontal: 16, paddingBottom: 12, gap: 12 } });
