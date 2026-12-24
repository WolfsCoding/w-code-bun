import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View as Box,
  VirtualizedList,
  type TextInputInstance,
} from "react-native";
import type { TerminalSize } from "../../../../packages/protocol/terminal";
import {
  control,
  newShell,
  shellOf,
  shellsOf,
  typed,
  type Key,
  type OpenShell,
  type ShellRef,
  type Span,
} from "../core/shell";
import { Button, Header, kit, Label, press, Problem, Row, Sheet, useWork } from "../ui/kit";
import { ansi, color, mono, TOUCH } from "../ui/theme";
import type { ScreenProps } from "./Threads";

const FONT = 12;
const LINE = 17;
const EDGE = 6;
/** So many letters are measured, and still fit on every phone. */
const SAMPLE = 40;
const SHOWN = 300;

/** The shells of a thread: the ones that run, and the ones it can start. */
export function Shells({ phone, session, view, id }: ScreenProps & { id: string }) {
  const thread = view.threads.find((item) => item.id === id);
  const cwd = thread && session.rootOf(thread);
  const { running, names } = shellsOf(view.info, id);
  const { busy, problem, run } = useWork();
  const open = (shell: ShellRef) => phone.go({ name: "shell", host: session.computer.id, id, shell });
  const end = async (shell: ShellRef) => {
    await session.call("endTerminal", shell.id);
    session.noteShells((shells) => shells.filter((item) => item.id !== shell.id));
  };
  return (
    <Box style={kit.body}>
      <Header
        title="Terminal"
        detail={
          <Label style={kit.small} lines={1}>
            {thread?.title}
          </Label>
        }
        back={phone.back}
      />
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={view.phase === "connecting"} onRefresh={session.reload} />
        }
      >
        {!!problem && (
          <Box style={kit.page}>
            <Problem>{problem}</Problem>
          </Box>
        )}
        {!!running.length && <Label style={[kit.small, kit.caption]}>Running</Label>}
        {running.map((shell, i) => (
          <Box key={shell.id} style={styles.shell}>
            <Box style={styles.fill}>
              <Row
                title={`${i + 1}. ${shell.profile}`}
                detail={
                  shell.viewed ? "On another screen, which loses it when you open it here" : shell.cwd
                }
                onPress={() => open(shell)}
              />
            </Box>
            <Button
              style={kit.quiet}
              kind="danger"
              disabled={busy}
              onPress={() => run(() => end(shell))}
            >
              End
            </Button>
          </Box>
        ))}
        {thread && cwd && !!names.length && (
          <>
            <Label style={[kit.small, kit.caption]}>Start</Label>
            {names.map((name) => (
              <Row key={name} title={name} onPress={() => open(newShell(thread, name, cwd))} />
            ))}
          </>
        )}
        {!names.length && (
          <Label style={kit.empty}>
            {view.info ? "This computer has no terminal for this phone." : "Connecting…"}
          </Label>
        )}
        {!!names.length && !cwd && (
          <Label style={kit.empty}>The folder of this thread is not open on the computer.</Label>
        )}
      </ScrollView>
    </Box>
  );
}

export function ShellScreen(props: ScreenProps & { shell: ShellRef }) {
  const [letter, setLetter] = useState(0);
  const [room, setRoom] = useState<{ width: number; height: number }>();
  return (
    <KeyboardAvoidingView style={kit.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Box style={styles.measure} aria-hidden>
        <Text
          allowFontScaling={false}
          style={styles.code}
          onLayout={({ nativeEvent }) => setLetter(nativeEvent.layout.width / SAMPLE)}
        >
          {"0".repeat(SAMPLE)}
        </Text>
      </Box>
      <Running {...props} size={letter && room ? sizeOf(room, letter) : undefined} onRoom={setRoom} />
    </KeyboardAvoidingView>
  );
}
const sizeOf = ({ width, height }: { width: number; height: number }, letter: number): TerminalSize => ({
  cols: (width - 2 * EDGE) / letter,
  rows: height / LINE,
});

type RunningProps = ScreenProps & {
  shell: ShellRef;
  size?: TerminalSize;
  onRoom: (room: { width: number; height: number }) => void;
};
function Running({ phone, session, view, shell: ref, size, onRoom }: RunningProps) {
  const [shell, setShell] = useState<OpenShell>();
  const [sheet, setSheet] = useState<"menu" | "text">();
  const { busy, problem, run } = useWork();
  const isMeasured = !!size;
  useEffect(() => {
    if (!size) return;
    const colors = { ansi, foreground: color.fg, background: color.bg };
    const shell = shellOf(session, ref, colors, size);
    setShell(shell);
    return shell.leave;
  }, [isMeasured]);
  useEffect(() => size && shell?.resize(size), [shell, size?.cols, size?.rows]);
  // Its connection breaks together with the one of the app, and may not say so.
  useEffect(() => {
    if (!shell || view.phase !== "ready") return;
    const { closed } = shell.get();
    if (!closed || closed.isLost) shell.connect();
  }, [shell, view.phase]);
  const end = () =>
    run(async () => {
      await session.call("endTerminal", ref.id);
      session.noteShells((shells) => shells.filter((item) => item.id !== ref.id));
      phone.back();
    });
  return (
    <>
      <Header
        title={ref.profile}
        detail={
          <Label style={kit.small} lines={1}>
            {ref.cwd}
          </Label>
        }
        back={phone.back}
      >
        <Button style={kit.quiet} onPress={() => setSheet("menu")}>
          Menu
        </Button>
      </Header>
      <Box style={styles.fill} onLayout={({ nativeEvent }) => onRoom(nativeEvent.layout)}>
        {shell && <Lines shell={shell} />}
      </Box>
      {!!problem && (
        <Box style={styles.status}>
          <Problem>{problem}</Problem>
        </Box>
      )}
      {shell && <Keys shell={shell} isReady={view.phase === "ready"} />}
      {shell && sheet === "menu" && (
        <Sheet title={ref.profile} close={() => setSheet(undefined)}>
          <Row title="Select text" onPress={() => setSheet("text")} />
          <Row
            title="Clear"
            onPress={() => {
              shell.clear();
              setSheet(undefined);
            }}
          />
          <Row
            title="End"
            detail="Stops the shell and what runs in it"
            onPress={() => {
              setSheet(undefined);
              if (!busy) void end();
            }}
          />
        </Sheet>
      )}
      {shell && sheet === "text" && (
        <Sheet title="Hold to select" close={() => setSheet(undefined)}>
          <Text selectable style={[styles.code, styles.select]}>
            {shell.text(SHOWN)}
          </Text>
        </Sheet>
      )}
    </>
  );
}

function Lines({ shell }: { shell: OpenShell }) {
  const { length, version } = useSyncExternalStore(shell.watch, shell.get);
  return (
    <VirtualizedList
      // The newest line is the first, so the list stays at the end while the shell prints.
      inverted
      data={shell}
      extraData={version}
      getItemCount={() => length}
      getItem={(_, i) => length - 1 - i}
      getItemLayout={(_, index) => ({ length: LINE, offset: LINE * index, index })}
      keyExtractor={String}
      initialNumToRender={50}
      keyboardShouldPersistTaps="always"
      renderItem={({ item }: { item: number }) => <Line spans={shell.line(item)} />}
    />
  );
}
const Line = memo(
  ({ spans }: { spans: Span[] }) => (
    <Box style={styles.line}>
      <Text allowFontScaling={false} style={styles.code}>
        {spans.map((span, i) => (
          <Text
            key={i}
            style={{
              color: span.color,
              backgroundColor: span.background,
              fontWeight: span.bold ? "700" : undefined,
              fontStyle: span.italic ? "italic" : undefined,
              opacity: span.dim ? 0.6 : undefined,
              textDecorationLine: span.underline
                ? "underline"
                : span.strike
                  ? "line-through"
                  : undefined,
            }}
          >
            {span.text}
          </Text>
        ))}
      </Text>
    </Box>
  ),
  (before, after) => JSON.stringify(before.spans) === JSON.stringify(after.spans),
);

const keys: { key: Key; title: string }[] = [
  { key: "Esc", title: "Esc" },
  { key: "Tab", title: "Tab" },
  { key: "Up", title: "↑" },
  { key: "Down", title: "↓" },
  { key: "Left", title: "←" },
  { key: "Right", title: "→" },
  { key: "Home", title: "Home" },
  { key: "End", title: "End" },
  { key: "Page up", title: "PgUp" },
  { key: "Page down", title: "PgDn" },
];
/** The phone's keyboard, and the keys it does not have. */
function Keys({ shell, isReady }: { shell: OpenShell; isReady: boolean }) {
  const { isOpen, closed } = useSyncExternalStore(shell.watch, shell.get);
  const field = useRef<TextInputInstance>(null);
  /** What stands in the field, which only exists to hear the keyboard. The shell shows the rest. */
  const [text, setText] = useState("");
  const [isControl, setControl] = useState(false);
  function send(data: string) {
    shell.input(data);
    setText("");
    setControl(false);
  }
  function type(next: string) {
    const change = typed(text, next);
    if (isControl && change) return send(control(change));
    shell.input(change);
    setText(next);
  }
  if (closed || !isOpen)
    return (
      <Box style={styles.status} role="status">
        <Label style={styles.fill}>{closed?.text ?? "Connecting…"}</Label>
        {closed && isReady && (
          <Button onPress={shell.connect}>{closed.isRunning ? "Reconnect" : "Start again"}</Button>
        )}
      </Box>
    );
  const cap = (label: string, title: string, onPress: () => void, isOn?: boolean) => (
    <Pressable
      key={label}
      role="button"
      aria-label={label}
      aria-pressed={isOn}
      onPress={onPress}
      style={press([styles.key, isOn && kit.main])}
    >
      <Label>{title}</Label>
    </Pressable>
  );
  return (
    <Box style={styles.bar}>
      <TextInput
        ref={field}
        aria-label="Type into the terminal"
        autoFocus
        value={text}
        onChangeText={type}
        onSubmitEditing={() => send("\r")}
        onKeyPress={({ nativeEvent }) => {
          if (nativeEvent.key === "Backspace" && !text) shell.input("\x7f");
        }}
        submitBehavior="submit"
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        smartInsertDelete={false}
        // The only one on Android that suggests no words.
        keyboardType={Platform.OS === "android" ? "visible-password" : "default"}
        caretHidden
        style={styles.field}
      />
      <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}>
        {cap("Keyboard", "⌨", () => {
          // Android keeps the focus of a keyboard that was put away.
          field.current?.blur();
          field.current?.focus();
        })}
        {cap("Control", "Ctrl", () => setControl(!isControl), isControl)}
        {cap("Control C", "^C", () => send("\x03"))}
        {keys.map(({ key, title }) =>
          cap(key, title, () => {
            shell.press(key, isControl);
            setText("");
            setControl(false);
          }),
        )}
      </ScrollView>
    </Box>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  shell: { flexDirection: "row", alignItems: "center", paddingRight: 8 },
  measure: { position: "absolute", opacity: 0, alignItems: "flex-start", width: 320 },
  code: { fontFamily: mono, fontSize: FONT, lineHeight: LINE, color: color.fg },
  line: { height: LINE, overflow: "hidden", paddingHorizontal: EDGE },
  select: { paddingHorizontal: 16, paddingBottom: 16 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    backgroundColor: color.bar,
  },
  bar: { backgroundColor: color.bar },
  field: { position: "absolute", width: 1, height: 1, opacity: 0, fontSize: 16 },
  key: {
    minWidth: TOUCH,
    height: TOUCH,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
  },
});
