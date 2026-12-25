import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Image,
  KeyboardAvoidingView,
  PixelRatio,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View as Box,
  type GestureResponderEvent,
  type TextInputInstance,
} from "react-native";
import type { BrowserTab } from "../../../../packages/browser/types";
import { browserOf, type BrowserView, type OpenBrowser, type PageKey } from "../core/browser";
import { Cap, KeyField, showKeyboard } from "../ui/Keys";
import { Button, Field, Header, kit, Label, Problem, Row, Sheet } from "../ui/kit";
import { color } from "../ui/theme";
import type { ScreenProps } from "./Threads";

/** How far a finger moves before it scrolls instead of tapping. */
const SLACK = 8;
/** Sharper pictures would not look better on a phone, and take longer to arrive. */
const SHARPEST = 2;
const nameOf = ({ title, url }: BrowserTab) => title || url || "New tab";

/** The computer's built-in browser, with the pages of one thread. */
export function Browser({ phone, session, view, id }: ScreenProps & { id: string }) {
  const [browser] = useState(() => browserOf(session, id, Math.min(SHARPEST, PixelRatio.get())));
  const shown = useSyncExternalStore(browser.watch, browser.get);
  const [isTabs, setTabs] = useState(false);
  useEffect(() => browser.leave, [browser]);
  // Its connection breaks together with the one of the app, and may not say so.
  useEffect(() => {
    if (view.phase !== "ready") return;
    const { closed } = browser.get();
    if (!closed || closed.isLost) browser.connect();
  }, [browser, view.phase]);
  const { state, isOpen, closed, isAvailable, problem } = shown;
  const tab = state.tabs.find((item) => item.id === state.active);
  const props = { browser, shown, tab };
  return (
    <KeyboardAvoidingView style={kit.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Header title={tab ? nameOf(tab) : "Browser"} back={phone.back}>
        {isOpen && (
          <Button style={kit.quiet} onPress={() => setTabs(true)}>
            {state.tabs.length === 1 ? "1 tab" : state.tabs.length + " tabs"}
          </Button>
        )}
      </Header>
      {!isOpen ? (
        <Box style={kit.page}>
          <Label style={kit.empty}>{closed?.text ?? "Connecting…"}</Label>
          {closed && view.phase === "ready" && <Button onPress={browser.connect}>Try again</Button>}
        </Box>
      ) : !isAvailable ? (
        <Label style={kit.empty}>
          The computer needs Microsoft Edge, Google Chrome or Chromium for the browser.
        </Label>
      ) : (
        <>
          <Address key={tab?.id} {...props} />
          {!!(problem || tab?.error || tab?.notice) && (
            <Box style={styles.notice}>
              <Problem>{problem || tab?.error || ""}</Problem>
              {!!tab?.notice && <Label style={kit.small}>{tab.notice}</Label>}
            </Box>
          )}
          <Agent {...props} />
          {tab?.url ? <Page {...props} tab={tab} /> : <Start {...props} />}
        </>
      )}
      {isTabs && (
        <Sheet title="Tabs" close={() => setTabs(false)}>
          {state.tabs.map((item) => (
            <Box key={item.id} style={styles.line}>
              <Box style={styles.fill}>
                <Row
                  title={nameOf(item)}
                  detail={item.url}
                  selected={item.id === state.active}
                  onPress={() => {
                    browser.select(item.id);
                    setTabs(false);
                  }}
                />
              </Box>
              <Button style={kit.quiet} onPress={() => browser.close(item.id)}>
                Close
              </Button>
            </Box>
          ))}
          <Row
            title="New tab"
            onPress={() => {
              browser.openTab();
              setTabs(false);
            }}
          />
        </Sheet>
      )}
    </KeyboardAvoidingView>
  );
}

type Props = { browser: OpenBrowser; shown: BrowserView; tab?: BrowserTab };
function Address({ browser, tab }: Props) {
  const [typed, setTyped] = useState<string>();
  return (
    <Box style={styles.address}>
      <TextInput
        aria-label="Address"
        placeholder="Address, port or search"
        placeholderTextColor={color.muted}
        value={typed ?? tab?.url ?? ""}
        onChangeText={setTyped}
        onBlur={() => setTyped(undefined)}
        onSubmitEditing={() => {
          if (typed?.trim()) browser.open(typed);
          setTyped(undefined);
        }}
        selectTextOnFocus
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={Platform.OS === "ios" ? "web-search" : "default"}
        returnKeyType="go"
        style={[kit.input, styles.fill]}
      />
    </Box>
  );
}
/** A tab without an address, with the web servers that run on the computer. */
function Start({ browser, shown: { servers } }: Props) {
  return (
    <ScrollView keyboardShouldPersistTaps="handled">
      <Label style={[kit.small, kit.caption]}>Servers on the computer</Label>
      {servers?.map(({ port, url, title }) => (
        <Row key={port} title={title || url} detail={url} onPress={() => browser.open(url)} />
      ))}
      <Label style={kit.empty}>
        {!servers ? "Looking…" : "Enter an address above, or start a dev server and look again."}
      </Label>
      {servers && (
        <Button style={styles.again} onPress={browser.findServers}>
          Look again
        </Button>
      )}
    </ScrollView>
  );
}

const pageKeys: { key: PageKey; title: string; label: string }[] = [
  { key: "Tab", title: "Tab", label: "Tab" },
  { key: "Escape", title: "Esc", label: "Escape" },
  { key: "ArrowUp", title: "↑", label: "Up" },
  { key: "ArrowDown", title: "↓", label: "Down" },
];
function Page({ browser, shown, tab }: Props & { tab: BrowserTab }) {
  const { frames, page, menu } = shown;
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const field = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");
  const fit = page ? Math.min(1, room.width / page.width, room.height / page.height) : 1;
  const latest = useRef(fit);
  latest.current = fit;
  const finger = useMemo(() => {
    let start = { x: 0, y: 0 };
    let last = { x: 0, y: 0 };
    let isScroll = false;
    return {
      onStartShouldSetResponder: () => true,
      onResponderTerminationRequest: () => false,
      onResponderGrant({ nativeEvent: at }: GestureResponderEvent) {
        start = { x: at.locationX / latest.current, y: at.locationY / latest.current };
        last = { x: at.pageX, y: at.pageY };
        isScroll = false;
      },
      onResponderMove({ nativeEvent: at }: GestureResponderEvent) {
        const [dx, dy] = [last.x - at.pageX, last.y - at.pageY];
        if (!isScroll && Math.hypot(dx, dy) < SLACK) return;
        isScroll = true;
        last = { x: at.pageX, y: at.pageY };
        browser.scroll(start.x, start.y, dx / latest.current, dy / latest.current);
      },
      onResponderRelease() {
        if (isScroll) return;
        browser.tap(start.x, start.y);
        setText("");
      },
    };
  }, [browser]);
  return (
    <>
      <Box
        style={styles.room}
        onLayout={({ nativeEvent: { layout } }) => {
          setRoom(layout);
          browser.resize(layout);
        }}
      >
        <Box
          role="img"
          aria-label={"Page: " + nameOf(tab)}
          style={page && { width: page.width * fit, height: page.height * fit }}
          {...finger}
        >
          {/* The last picture stays until the next one can be seen. */}
          {frames.map(({ id, uri }) => (
            <Image
              key={id}
              source={{ uri }}
              fadeDuration={0}
              onLoad={() => browser.drawn(id)}
              onError={() => browser.drawn(id)}
              style={[StyleSheet.absoluteFill, styles.picture]}
            />
          ))}
        </Box>
        {!frames.length && !tab.error && <Label style={kit.empty}>Loading…</Label>}
      </Box>
      <Box style={styles.bar}>
        <KeyField
          ref={field}
          label="Type into the page"
          text={text}
          onText={(next) => {
            browser.type(text, next);
            setText(next);
          }}
          onEnter={() => {
            browser.press("Enter");
            setText("");
          }}
          onErase={() => browser.press("Backspace")}
        />
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}>
          <Cap label="Page back" title="←" disabled={!tab.back} onPress={() => browser.history(-1)} />
          <Cap
            label="Page forward"
            title="→"
            disabled={!tab.forward}
            onPress={() => browser.history(1)}
          />
          {tab.loading ? (
            <Cap label="Stop loading" title="Stop" onPress={browser.stop} />
          ) : (
            <Cap label="Reload" title="Reload" onPress={browser.reload} />
          )}
          <Cap label="Keyboard" title="⌨" onPress={() => showKeyboard(field.current)} />
          {pageKeys.map(({ key, title, label }) => (
            <Cap
              key={key}
              label={label}
              title={title}
              onPress={() => {
                browser.press(key);
                setText("");
              }}
            />
          ))}
        </ScrollView>
      </Box>
      {menu && (
        <Sheet title="Choose" close={() => browser.choose(null)}>
          {menu.options.map(({ label, disabled }, i) =>
            disabled ? (
              <Label key={i} style={styles.off}>
                {label}
              </Label>
            ) : (
              <Row key={i} title={label} selected={i === menu.value} onPress={() => browser.choose(i)} />
            ),
          )}
        </Sheet>
      )}
      {tab.dialog && <Question key={tab.dialog.message} browser={browser} dialog={tab.dialog} />}
    </>
  );
}
/** A message of the page, which waits until it is answered. */
function Question(props: { browser: OpenBrowser; dialog: NonNullable<BrowserTab["dialog"]> }) {
  const { type, message, value } = props.dialog;
  const { answerPage } = props.browser;
  const [text, setText] = useState(value);
  return (
    <Sheet title="Message from the page" close={() => answerPage(type === "alert")}>
      <Box style={kit.form}>
        <Label>
          {type === "beforeunload" ? "Leave this page? Changes you made may not be saved." : message}
        </Label>
        {type === "prompt" && <Field label="Answer" value={text} onChangeText={setText} autoFocus />}
        <Button kind="main" onPress={() => answerPage(true, type === "prompt" ? text : undefined)}>
          {type === "beforeunload" ? "Leave" : "OK"}
        </Button>
        {type !== "alert" && <Button onPress={() => answerPage(false)}>Cancel</Button>}
      </Box>
    </Sheet>
  );
}
/** What the agent does in this browser, and the user's say in it. */
function Agent({ browser, shown }: Props) {
  const { agent, ask, stopped } = shown.state;
  if (ask)
    return (
      <Box style={styles.ask} role="alert">
        <Label>Let the agent use this page?</Label>
        <Label style={kit.small}>{ask.action + "\n" + (ask.site || "No page is open yet")}</Label>
        <Box style={styles.answers}>
          <Button onPress={() => browser.answerAgent(false)}>Deny</Button>
          {!!ask.site && <Button onPress={() => browser.answerAgent(true, true)}>Always here</Button>}
          <Button kind="main" onPress={() => browser.answerAgent(true)}>
            Allow
          </Button>
        </Box>
      </Box>
    );
  if (!stopped && !agent) return null;
  return (
    <Box style={[styles.ask, styles.line]} role="status">
      <Label style={[kit.small, styles.fill]}>
        {stopped ? "You stopped the agent. It can neither read nor use this browser." : agent}
      </Label>
      <Button onPress={() => browser.stopAgent(!stopped)}>{stopped ? "Let it continue" : "Stop"}</Button>
    </Box>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  address: { flexDirection: "row", paddingHorizontal: 12, paddingBottom: 8, backgroundColor: color.bar },
  notice: { paddingHorizontal: 16, paddingVertical: 8, gap: 4 },
  room: { flex: 1, alignItems: "center", overflow: "hidden" },
  picture: { resizeMode: "contain" },
  bar: { backgroundColor: color.bar },
  again: { alignSelf: "center" },
  off: { color: color.muted, paddingHorizontal: 16, paddingVertical: 12 },
  ask: { padding: 12, gap: 8, backgroundColor: color.raised },
  answers: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
