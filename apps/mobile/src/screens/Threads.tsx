import { useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, SectionList, StyleSheet, Text, TextInput, View as Box } from "react-native";
import type { Thread } from "../../../../packages/protocol";
import { age } from "../../../workbench/app/state";
import type { Edit } from "../../../workbench/threadbar/model";
import { groupThreads, labelOf, needsYou, rowKey, rowsOf, type Row as ThreadRow } from "../core/list";
import { privacyOf, shown } from "../core/link";
import type { Open, Phone } from "../core/phone";
import { searchRows, type Hit } from "../core/search";
import type { Session, View } from "../core/session";
import { Button, Header, kit, Label, press, Problem, Row, Sheet } from "../ui/kit";
import { Swipe } from "../ui/Swipe";
import { color } from "../ui/theme";
import { isAsleep, mainAction, ThreadSheet } from "./ThreadSheet";

export type ScreenProps = { phone: Phone; session: Session; view: View };

const words = {
  connecting: "Connecting…",
  ready: "Connected",
  offline: "Offline",
  ended: "Signed out",
};
/** Whether the phone hears from the computers, and whether others can listen. */
export function Connection({ open }: { open: Open[] }) {
  const isOpen = open.some(({ session }) => privacyOf(session.computer) === "open");
  const away = open.filter(({ view }) => view.phase !== "ready");
  const [first = open[0]] = away;
  const word =
    open.length === 1
      ? words[first.view.phase]
      : away.length
        ? away.length === 1
          ? first.session.computer.label + ": " + words[first.view.phase].toLowerCase()
          : `${away.length} of ${open.length} not connected`
        : `${open.length} connected`;
  return (
    <Box style={styles.connection}>
      <Box style={[styles.dot, { backgroundColor: away.length ? color.warning : color.positive }]} />
      <Label style={kit.small} lines={1}>
        {word}
        {isOpen && <Text style={{ color: color.warning }}> · Not encrypted</Text>}
      </Label>
    </Box>
  );
}

const pages = [
  ["pulls", "Pull requests"],
  ["issues", "Issues"],
  ["tasks", "Scheduled tasks"],
  ["usage", "Usage"],
  ["settings", "Settings"],
] as const;
type Undo = { text: string; run: () => void };
const UNDO_FOR = 6000;
/** What was searched, for the way back from a thread it found. */
let searched = "";

export function Threads({ phone }: { phone: Phone }) {
  const { computers, notice, only } = useSyncExternalStore(phone.watch, phone.get);
  const all = useSyncExternalStore(phone.all.watch, phone.all.get);
  const [switches, setSwitches] = useState(false);
  const [menu, setMenu] = useState(false);
  const [settled, setSettled] = useState(false);
  const [typed, setTyped] = useState(searched);
  const search = (text: string) => setTyped((searched = text));
  const [picked, setPicked] = useState<{ row: ThreadRow; start?: "snooze" }>();
  const [undo, setUndo] = useState<Undo>();
  const query = useDeferredValue(typed.trim());
  const open = only ? all.filter(({ session }) => session.computer.id === only) : all;
  const rows = useMemo(() => rowsOf(open), [all, only]);
  const hits = useMemo(() => (query ? searchRows(rows, query) : []), [rows, query]);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(undefined), UNDO_FOR);
    return () => clearTimeout(timer);
  }, [undo]);

  const isOne = open.length === 1;
  const title = isOne ? open[0].session.computer.label : "All computers";
  const problems = open.flatMap(({ session, view }) =>
    view.problem ? [(isOne ? "" : session.computer.label + ": ") + view.problem] : [],
  );
  const sections: { title: string; count: number; data: Hit[] }[] = query
    ? [{ title: hits.length + (hits.length === 1 ? " match" : " matches"), count: 0, data: hits }]
    : groupThreads(rows, Date.now()).map(({ title, rows }) => ({
        title,
        count: rows.length,
        data: title === "Settled" && !settled ? [] : rows.map((row) => ({ row })),
      }));
  const sessionOf = ({ host }: ThreadRow) =>
    all.find(({ session }) => session.computer.id === host)?.session;
  function place(row: ThreadRow, edit: Edit, done: string) {
    const session = sessionOf(row);
    if (!session) return;
    const { thread } = row;
    session.place(thread.id, edit);
    const before = Object.fromEntries(
      (Object.keys(edit) as (keyof Edit)[]).map((key) => [key, thread[key]]),
    ) as Edit;
    setUndo({
      text: `${done}: ${edit.title ?? thread.title}`,
      run: () => session.place(thread.id, before),
    });
  }
  const swipes = (row: ThreadRow) => {
    const { thread, busy } = row;
    if (thread.movedTo) return [];
    const main = mainAction(thread, busy);
    return [
      ...(main
        ? [
            {
              title: main.title,
              run: () => place(row, main.edit, main.title === "Settle" ? "Settled" : "Reopened"),
            },
          ]
        : []),
      ...(thread.settled || thread.archivedAt || needsYou(busy)
        ? []
        : isAsleep(thread)
          ? [{ title: "Wake", run: () => place(row, { snoozedUntil: undefined }, "Woken") }]
          : [{ title: "Snooze", run: () => setPicked({ row, start: "snooze" }) }]),
    ];
  };
  const isLoading = open.some(({ view }) => !view.info);
  return (
    <Box style={kit.body}>
      <Header
        title={title}
        titleLabel={title + ", switch computer"}
        detail={open.length > 0 && <Connection open={open} />}
        onTitle={() => setSwitches(true)}
      >
        <Button style={kit.quiet} onPress={() => setMenu(true)}>
          Menu
        </Button>
      </Header>
      {!!(notice || problems.length) && (
        <Pressable style={styles.notice} onPress={phone.clearNotice}>
          <Problem>{notice || problems.join("\n")}</Problem>
        </Pressable>
      )}
      <Box style={styles.search}>
        <TextInput
          aria-label="Search threads"
          placeholder="Search threads and messages"
          placeholderTextColor={color.muted}
          value={typed}
          onChangeText={search}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={[kit.input, styles.searchInput]}
        />
        {!!typed && (
          <Button style={kit.quiet} onPress={() => search("")}>
            Clear
          </Button>
        )}
      </Box>
      <SectionList
        sections={sections}
        keyExtractor={({ row }) => rowKey(row)}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <Label style={kit.empty}>
            {query ? "" : isLoading ? "Loading threads…" : "No threads yet. Start one below."}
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
        renderItem={({ item: { row, text, message } }) => (
          <Swipe actions={swipes(row)}>
            <Row
              title={row.thread.title}
              onPress={() => phone.go({ name: "thread", host: row.host, id: row.thread.id, message })}
              onLongPress={() => setPicked({ row })}
              detail={<Detail row={row} text={text} isOne={computers.length < 2 || !!only} />}
            >
              <Label style={kit.small}>{age(row.thread.updated)}</Label>
            </Row>
          </Swipe>
        )}
      />
      {undo && (
        <Box style={styles.undo} role="status">
          <Label style={styles.undoText} lines={1}>
            {undo.text}
          </Label>
          <Button
            style={kit.quiet}
            onPress={() => {
              undo.run();
              setUndo(undefined);
            }}
          >
            Undo
          </Button>
        </Box>
      )}
      <Box style={styles.bottom}>
        <Button
          kind="main"
          disabled={!open.some(({ view }) => view.phase === "ready" && view.projects.length)}
          onPress={() => phone.go({ name: "new" })}
        >
          New thread
        </Button>
      </Box>
      {picked && (
        <Picked
          picked={picked}
          rows={rows}
          session={sessionOf(picked.row)}
          place={place}
          close={() => setPicked(undefined)}
        />
      )}
      {menu && (
        <Sheet title="W Code" close={() => setMenu(false)}>
          {pages.map(([name, title]) => (
            <Row key={name} title={title} onPress={() => phone.go({ name })} />
          ))}
        </Sheet>
      )}
      {switches && (
        <Sheet title="Computers" close={() => setSwitches(false)}>
          {computers.length > 1 && (
            <Row
              title="All computers"
              selected={!only}
              onPress={() => {
                setSwitches(false);
                phone.show();
              }}
            />
          )}
          {computers.map((computer) => (
            <Row
              key={computer.id}
              title={computer.label}
              detail={shown(computer)}
              selected={computer.id === only || computers.length === 1}
              onPress={() => {
                setSwitches(false);
                phone.show(computers.length > 1 ? computer.id : undefined);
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
function Detail({ row, text, isOne }: { row: ThreadRow; text?: string; isOne: boolean }) {
  const { thread, busy, project, computer } = row;
  const label = labelOf(thread, busy);
  const tone = needsYou(busy) ? color.warning : label === "Failed" ? color.negative : color.blue;
  return (
    <>
      <Label style={kit.small} lines={1}>
        {!!label && <Text style={{ color: tone }}>{label + " · "}</Text>}
        {isOne ? project : project + " · " + computer}
      </Label>
      {!!text && (
        <Label style={kit.small} lines={2}>
          {text}
        </Label>
      )}
    </>
  );
}
/** The menu of a row, with the thread as it is now rather than when it was pressed. */
function Picked(props: {
  picked: { row: ThreadRow; start?: "snooze" };
  rows: ThreadRow[];
  session?: Session;
  place: (row: ThreadRow, edit: Edit, done: string) => void;
  close: () => void;
}) {
  const { picked, session, close } = props;
  const row = props.rows.find((item) => rowKey(item) === rowKey(picked.row));
  if (!row || !session) return null;
  return (
    <ThreadSheet
      session={session}
      thread={row.thread satisfies Thread}
      busy={row.busy}
      start={picked.start}
      place={(edit, done) => props.place(row, edit, done)}
      close={close}
    />
  );
}
const styles = StyleSheet.create({
  connection: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  notice: { padding: 12, backgroundColor: color.raised },
  search: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingTop: 10,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
  },
  searchInput: { flex: 1 },
  list: { paddingBottom: 16, width: "100%", maxWidth: 760, alignSelf: "center" },
  section: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6 },
  undo: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 12,
    paddingLeft: 14,
    borderRadius: 10,
    backgroundColor: color.raised,
  },
  undoText: { flex: 1 },
  bottom: { padding: 12, width: "100%", maxWidth: 760, alignSelf: "center" },
});
