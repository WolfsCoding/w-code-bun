import { useState, useSyncExternalStore } from "react";
import { Pressable, SectionList, StyleSheet, Text, View as Box } from "react-native";
import { groupThreads, labelOf, needsYou } from "../core/list";
import { privacyOf, shown } from "../core/link";
import type { Phone } from "../core/phone";
import type { Session, View } from "../core/session";
import { age } from "../../../workbench/app/state";
import { Button, Header, kit, Label, press, Problem, Row, Sheet } from "../ui/kit";
import { color } from "../ui/theme";

export type ScreenProps = { phone: Phone; session: Session; view: View };

/** Whether the phone hears from the computer, and whether others can listen. */
export function Connection({ session, view }: Pick<ScreenProps, "session" | "view">) {
  const isOpen = privacyOf(session.computer) === "open";
  const word = {
    connecting: "Connecting…",
    ready: "Connected",
    offline: "Offline",
    ended: "Signed out",
  };
  const tone = view.phase === "ready" ? color.positive : color.warning;
  return (
    <Box style={styles.connection}>
      <Box style={[styles.dot, { backgroundColor: tone }]} />
      <Label style={kit.small} lines={1}>
        {word[view.phase]}
        {isOpen && <Text style={{ color: color.warning }}> · Not encrypted</Text>}
      </Label>
    </Box>
  );
}
export function Threads({ phone, session, view }: ScreenProps) {
  const { computers, notice } = useSyncExternalStore(phone.watch, phone.get);
  const [switches, setSwitches] = useState(false);
  const [settled, setSettled] = useState(false);
  const groups = groupThreads(view, Date.now());
  const names = new Map(view.projects.map(({ id, name }) => [id, name]));
  const sections = groups.map(({ title, threads }) => ({
    title,
    count: threads.length,
    data: title === "Settled" && !settled ? [] : threads,
  }));
  return (
    <Box style={kit.body}>
      <Header
        title={session.computer.label}
        detail={<Connection session={session} view={view} />}
        onTitle={() => setSwitches(true)}
      >
        <Button style={styles.quiet} onPress={() => phone.go({ name: "settings" })}>
          Settings
        </Button>
      </Header>
      {!!(notice || view.problem) && (
        <Pressable style={styles.notice} onPress={phone.clearNotice}>
          <Problem>{notice || view.problem}</Problem>
        </Pressable>
      )}
      <SectionList
        sections={sections}
        keyExtractor={({ id }) => id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <Label style={styles.empty}>
            {view.info ? "No threads yet. Start one below." : "Loading threads…"}
          </Label>
        }
        renderSectionHeader={({ section: { title, count } }) =>
          title === "Settled" ? (
            <Pressable role="button" onPress={() => setSettled(!settled)} style={press(styles.section)}>
              <Label style={kit.small}>{(settled ? "Hide" : "Show") + " settled · " + count}</Label>
            </Pressable>
          ) : (
            <Box style={styles.section}>
              <Label style={[kit.small, title === "Needs you" && { color: color.warning }]}>
                {title}
              </Label>
            </Box>
          )
        }
        renderItem={({ item }) => {
          const busy = view.busy[item.id];
          const label = labelOf(item, busy);
          const tone = needsYou(busy) ? color.warning : label === "Failed" ? color.negative : color.blue;
          return (
            <Row
              title={item.title}
              onPress={() => phone.go({ name: "thread", id: item.id })}
              detail={
                <Label style={kit.small} lines={1}>
                  {!!label && <Text style={{ color: tone }}>{label + " · "}</Text>}
                  {names.get(item.project) ?? "No project"}
                </Label>
              }
            >
              <Label style={kit.small}>{age(item.updated)}</Label>
            </Row>
          );
        }}
      />
      <Box style={styles.bottom}>
        <Button
          kind="main"
          disabled={view.phase !== "ready" || !view.projects.length}
          onPress={() => phone.go({ name: "new" })}
        >
          New thread
        </Button>
      </Box>
      {switches && (
        <Sheet title="Computers" close={() => setSwitches(false)}>
          {computers.map((computer) => (
            <Row
              key={computer.id}
              title={computer.label}
              detail={shown(computer)}
              selected={computer.id === session.computer.id}
              onPress={() => {
                setSwitches(false);
                phone.select(computer.id);
              }}
            />
          ))}
          <Row
            title="Add a computer"
            onPress={() => {
              setSwitches(false);
              phone.go({ name: "pair" });
            }}
          />
        </Sheet>
      )}
    </Box>
  );
}
const styles = StyleSheet.create({
  connection: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  quiet: { backgroundColor: "transparent", paddingHorizontal: 10 },
  notice: { padding: 12, backgroundColor: color.raised },
  list: { paddingBottom: 16, width: "100%", maxWidth: 760, alignSelf: "center" },
  section: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6 },
  empty: { color: color.muted, padding: 24, textAlign: "center" },
  bottom: { padding: 12, width: "100%", maxWidth: 760, alignSelf: "center" },
});
