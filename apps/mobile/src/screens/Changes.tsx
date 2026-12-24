import { useEffect, useState } from "react";
import { FlatList, ScrollView, StyleSheet, Text, View as Box } from "react-native";
import type { GitEntry, GitScope } from "../../../../packages/protocol";
import { parsePatch, type Row as Line } from "../../../workbench/changes/patch";
import { nameOf } from "../../../workbench/app/state";
import { Button, Header, kit, Label, Problem, Row } from "../ui/kit";
import { color, mono } from "../ui/theme";
import type { ScreenProps } from "./Threads";

type Entry = GitEntry & { scope: GitScope };
/** More than this is slow to draw and nothing to read on a phone. */
const MOST = 3000;

function Patch({ patch }: { patch: string }) {
  const { rows, metadata } = parsePatch(patch, false);
  if (!rows.length)
    return <Label style={styles.empty}>{metadata.join("\n") || "Nothing to show for this file."}</Label>;
  const line = ({ left, hunk }: Line, i: number) => (
    <Text
      key={i}
      style={[
        styles.code,
        hunk !== undefined && styles.hunk,
        left?.sign === "+" && styles.added,
        left?.sign === "-" && styles.removed,
      ]}
    >
      {hunk ?? `${String(left?.next ?? left?.old ?? "").padStart(4)} ${left?.sign} ${left?.text}`}
    </Text>
  );
  return (
    <ScrollView>
      <ScrollView horizontal contentContainerStyle={styles.patch}>
        <Box style={styles.lines}>
          {rows.slice(0, MOST).map(line)}
          {rows.length > MOST && <Label style={styles.empty}>The rest is on the computer.</Label>}
        </Box>
      </ScrollView>
    </ScrollView>
  );
}

/** What is not committed in the folder a thread works in. */
export function Changes({ phone, session, view, id }: ScreenProps & { id: string }) {
  const thread = view.threads.find((item) => item.id === id);
  const root = thread && session.rootOf(thread);
  const [branch, setBranch] = useState("");
  const [entries, setEntries] = useState<Entry[]>();
  const [shown, setShown] = useState<{ entry: Entry; patch?: string }>();
  const [problem, setProblem] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!root) return;
    let isOver = false;
    setProblem("");
    session.callIn(root, "git").then(
      ({ branch, checkout }) => {
        if (isOver) return;
        setBranch(branch);
        setEntries([
          ...(checkout?.unstaged ?? []).map((entry) => ({ ...entry, scope: "unstaged" as const })),
          ...(checkout?.staged ?? []).map((entry) => ({ ...entry, scope: "staged" as const })),
        ]);
        if (!checkout) setProblem("This folder is not a Git repository.");
      },
      (error: Error) => !isOver && setProblem(error.message),
    );
    return () => {
      isOver = true;
    };
  }, [session, root, round]);
  async function open(entry: Entry) {
    setProblem("");
    setShown({ entry });
    try {
      const patch = await session.callIn(root!, "diff", entry.path, entry.scope, entry.from);
      setShown((now) => (now?.entry === entry ? { entry, patch } : now));
    } catch (error) {
      setShown(undefined);
      setProblem((error as Error).message);
    }
  }
  if (shown)
    return (
      <Box style={kit.body}>
        <Header
          title={nameOf(shown.entry.path)}
          detail={
            <Label style={kit.small} lines={1}>
              {shown.entry.path}
            </Label>
          }
          back={() => setShown(undefined)}
        />
        {shown.patch === undefined ? (
          <Label style={styles.empty}>Loading…</Label>
        ) : (
          <Patch patch={shown.patch} />
        )}
      </Box>
    );
  return (
    <Box style={kit.body}>
      <Header
        title="Changes"
        detail={<Label style={kit.small}>{branch || thread?.title}</Label>}
        back={phone.back}
      >
        <Button style={styles.quiet} onPress={() => setRound(round + 1)}>
          Refresh
        </Button>
      </Header>
      {!!problem && (
        <Box style={styles.empty}>
          <Problem>{problem}</Problem>
        </Box>
      )}
      <FlatList
        data={entries}
        keyExtractor={({ scope, path }) => scope + path}
        ListEmptyComponent={
          problem ? undefined : (
            <Label style={styles.empty}>{entries ? "Nothing is changed." : "Loading…"}</Label>
          )
        }
        renderItem={({ item }) => (
          <Row
            title={nameOf(item.path)}
            detail={
              <Label style={kit.small} lines={1}>
                {item.path + (item.scope === "staged" ? " · staged" : "")}
              </Label>
            }
            onPress={() => void open(item)}
          >
            <Label style={kit.small}>{item.status}</Label>
          </Row>
        )}
      />
    </Box>
  );
}
const styles = StyleSheet.create({
  quiet: { backgroundColor: "transparent", paddingHorizontal: 10 },
  empty: { color: color.muted, padding: 24, textAlign: "center" },
  patch: { minWidth: "100%", paddingVertical: 8 },
  lines: { minWidth: "100%" },
  code: { color: color.fg, fontFamily: mono, fontSize: 12, lineHeight: 18, paddingHorizontal: 10 },
  hunk: { color: color.muted, backgroundColor: color.bar },
  added: { backgroundColor: color.added },
  removed: { backgroundColor: color.removed },
});
