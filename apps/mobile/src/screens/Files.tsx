import { useMemo, useState } from "react";
import {
  FlatList,
  Image,
  ScrollView,
  SectionList,
  StyleSheet,
  TextInput,
  View as Box,
} from "react-native";
import { nameOf } from "../../../workbench/app/state";
import type { Phone } from "../core/phone";
import type { Session } from "../core/session";
import { Button, Header, kit, Label, Problem, Row } from "../ui/kit";
import { useLoad, useSettled, useStart, Waiting } from "../ui/load";
import { Markdown } from "../ui/Markdown";
import { color, mono } from "../ui/theme";
import type { ScreenProps } from "./Threads";

/** What was searched in each folder, for the way back from a file it found. */
const searched = new Map<string, string>();
const MOST = 300;

type Found = { title: string; detail?: string; path: string; line?: number; directory?: boolean };
type Place = { phone: Phone; session: Session; root: string; id: string };
const opener =
  ({ phone, session, id }: Place) =>
  ({ path, line, directory }: Found) => {
    const place = { host: session.computer.id, id, path };
    phone.go(directory ? { name: "files", ...place } : { name: "file", ...place, line });
  };

/** A folder of the place a thread works in. The top one also searches. */
export function Files(props: ScreenProps & { id: string; path: string }) {
  const { phone, session, view, id, path } = props;
  const thread = view.threads.find((item) => item.id === id);
  const root = thread && session.rootOf(thread);
  const [typed, setTyped] = useState(searched.get(root ?? "") ?? "");
  const query = useSettled(typed.trim());
  function search(text: string) {
    setTyped(text);
    searched.set(root!, text);
  }
  const place = root && { phone, session, root, id };
  return (
    <Box style={kit.body}>
      <Header
        title={path ? nameOf(path) : "Files"}
        detail={
          <Label style={kit.small} lines={1}>
            {path || thread?.title}
          </Label>
        }
        back={phone.back}
      />
      {!place && <Label style={kit.empty}>The folder of this thread is not open on the computer.</Label>}
      {place && !path && (
        <Box style={styles.search}>
          <TextInput
            aria-label="Search files"
            placeholder="Search names and text"
            placeholderTextColor={color.muted}
            value={typed}
            onChangeText={search}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={[kit.input, styles.fill]}
          />
          {!!typed && (
            <Button style={kit.quiet} onPress={() => search("")}>
              Clear
            </Button>
          )}
        </Box>
      )}
      {place &&
        (!path && typed.trim() ? (
          <Matches {...place} query={query} />
        ) : (
          <Folder {...place} path={path} />
        ))}
    </Box>
  );
}
function Folder({ path, ...place }: Place & { path: string }) {
  const { session, root } = place;
  const open = opener(place);
  const list = useLoad(root + "/" + path, () => session.callIn(root, "explore", path));
  const entries = useMemo(
    () =>
      list.data?.toSorted(
        (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
      ),
    [list.data],
  );
  if (!entries) return <Waiting load={list} />;
  return (
    <FlatList
      data={entries}
      keyExtractor={(entry) => entry.path}
      refreshing={list.loading}
      onRefresh={list.reload}
      ListHeaderComponent={<Problem>{list.problem}</Problem>}
      ListEmptyComponent={<Label style={kit.empty}>This folder is empty.</Label>}
      renderItem={({ item }) => (
        <Box style={item.ignored && styles.ignored}>
          <Row
            title={item.name + (item.directory ? "/" : "")}
            onPress={() => open({ ...item, title: item.name })}
          />
        </Box>
      )}
    />
  );
}
function Matches({ query, ...place }: Place & { query: string }) {
  const { session, root } = place;
  const open = opener(place);
  const names = useLoad(root + "\n" + query, () => session.callIn(root, "findPaths", query));
  const texts = useLoad(root + "\n" + query, () => session.callIn(root, "search", query));
  const named = (names.data?.entries ?? []).map(({ name, path, directory }): Found => ({
    title: name,
    detail: path,
    path,
    directory,
  }));
  const written = (texts.data ?? []).slice(0, MOST).map(({ path, line, text }): Found => ({
    title: text.trim(),
    detail: path + ":" + line,
    path,
    line,
  }));
  const sections = [
    { title: "Names", data: named },
    { title: "Text", data: written },
  ].filter(({ data }) => data.length);
  const isDone = !!names.data && !!texts.data;
  return (
    <SectionList
      sections={sections}
      keyExtractor={({ path, line = "" }, i) => `${path}:${line}:${i}`}
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={
        <Problem>{[...new Set([names.problem, texts.problem])].filter(Boolean).join("\n")}</Problem>
      }
      ListEmptyComponent={
        names.problem || texts.problem ? undefined : (
          <Label style={kit.empty}>{isDone ? "Nothing matches." : "Searching…"}</Label>
        )
      }
      renderSectionHeader={({ section }) => (
        <Box style={styles.section}>
          <Label style={kit.small}>{section.title}</Label>
        </Box>
      )}
      renderItem={({ item }) => (
        <Row title={item.title} detail={item.detail} onPress={() => open(item)} />
      )}
    />
  );
}

/** The kinds the system can draw. An SVG is shown as text. */
const isPicture = (path: string) => /\.(png|jpe?g|gif|webp|ico|avif)$/i.test(path);
const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

export function FileView(props: ScreenProps & { id: string; path: string; line?: number }) {
  const { phone, session, view, id, path, line } = props;
  const thread = view.threads.find((item) => item.id === id);
  const root = thread && session.rootOf(thread);
  const [isSource, setSource] = useState(line !== undefined || !isMarkdown(path));
  const file = useLoad(root + "\n" + path, async () => {
    if (!root) throw Error("The folder of this thread is not open on the computer.");
    if (isPicture(path)) return { image: await session.callIn(root, "replyImage", path) };
    return { text: (await session.callIn(root, "read", path)).text };
  });
  return (
    <Box style={kit.body}>
      <Header
        title={nameOf(path)}
        detail={
          <Label style={kit.small} lines={1}>
            {path}
          </Label>
        }
        back={phone.back}
      >
        {isMarkdown(path) && (
          <Button style={kit.quiet} onPress={() => setSource(!isSource)}>
            {isSource ? "Preview" : "Source"}
          </Button>
        )}
      </Header>
      {file.data?.image ? (
        <Image source={{ uri: file.data.image }} style={styles.fill} resizeMode="contain" alt={path} />
      ) : file.data?.text === undefined ? (
        <Waiting load={file} />
      ) : isSource ? (
        <Source text={file.data.text} line={line} />
      ) : (
        <ScrollView contentContainerStyle={kit.page}>
          <Markdown>{file.data.text}</Markdown>
        </ScrollView>
      )}
    </Box>
  );
}
function Source({ text, line }: { text: string; line?: number }) {
  const lines = useMemo(() => text.replace(/\r?\n$/, "").split(/\r?\n/), [text]);
  const at = line === undefined ? undefined : Math.min(line, lines.length) - 1;
  const start = useStart<string>(at, true);
  const gutter = { width: String(lines.length).length * 8 + 12 };
  return (
    <FlatList
      {...start}
      data={lines}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={60}
      contentContainerStyle={styles.source}
      renderItem={({ item, index }) => (
        <Box style={[styles.line, index === at && styles.found]}>
          <Label style={[styles.code, styles.number, gutter]}>{index + 1}</Label>
          {/* Lines wrap, since a phone is narrower than nearly all of them. */}
          <Label style={[styles.code, styles.fill]}>{item.replaceAll("\t", "  ")}</Label>
        </Box>
      )}
    />
  );
}
const styles = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", padding: 12 },
  fill: { flex: 1 },
  section: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 },
  ignored: { opacity: 0.55 },
  source: { paddingVertical: 8 },
  line: { flexDirection: "row", paddingRight: 10 },
  found: { backgroundColor: "#263e63" },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 19 },
  number: { color: color.muted, textAlign: "right", marginRight: 10 },
});
