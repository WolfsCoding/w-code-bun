import { useState, type ReactNode } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { color, TOUCH } from "./theme";

export const Label = ({
  children,
  style,
  lines,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  lines?: number;
}) => (
  <Text style={[kit.text, style]} numberOfLines={lines}>
    {children}
  </Text>
);

export function Screen({ children }: { children: ReactNode }) {
  return <SafeAreaView style={kit.screen}>{children}</SafeAreaView>;
}
/** A chevron drawn with two borders, since the app ships no icon font. */
function Chevron({ to }: { to: "left" | "right" | "down" }) {
  const turn = { left: "45deg", right: "-135deg", down: "-45deg" }[to];
  return <View style={[kit.chevron, { transform: [{ rotate: turn }] }]} />;
}
export function Header(props: {
  title: string;
  detail?: ReactNode;
  back?: () => void;
  onTitle?: () => void;
  titleLabel?: string;
  children?: ReactNode;
}) {
  const title = (
    <View style={kit.titles}>
      <View style={kit.titleLine}>
        <Text style={kit.title} numberOfLines={1} role="heading">
          {props.title}
        </Text>
        {props.onTitle && <Chevron to="down" />}
      </View>
      {props.detail}
    </View>
  );
  return (
    <View style={kit.header}>
      {props.back && (
        <Pressable role="button" aria-label="Back" onPress={props.back} style={press(kit.back)}>
          <Chevron to="left" />
        </Pressable>
      )}
      {props.onTitle ? (
        <Pressable
          role="button"
          aria-label={props.titleLabel}
          onPress={props.onTitle}
          style={press(kit.titlePress)}
        >
          {title}
        </Pressable>
      ) : (
        <View style={kit.titlePress}>{title}</View>
      )}
      {props.children}
    </View>
  );
}
export const press =
  (style?: StyleProp<ViewStyle>) =>
  ({ pressed }: { pressed: boolean }) => [style, pressed && kit.pressed];

/** Runs `work` once at a time, and says what went wrong. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const run = async (work: () => unknown) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}
export function Button(props: {
  children: string;
  onPress: () => unknown;
  kind?: "main" | "plain" | "danger";
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { kind = "plain", disabled } = props;
  return (
    <Pressable
      role="button"
      aria-disabled={disabled}
      disabled={disabled}
      onPress={props.onPress}
      style={press([kit.button, kind === "main" && kit.main, disabled && kit.disabled, props.style])}
    >
      <Text style={[kit.buttonText, kind === "danger" && { color: color.negative }]} numberOfLines={1}>
        {props.children}
      </Text>
    </Pressable>
  );
}
export function Field({ label, ...input }: TextInputProps & { label: string }) {
  return (
    <View style={kit.field}>
      <Label style={kit.small}>{label}</Label>
      <TextInput
        aria-label={label}
        placeholderTextColor={color.muted}
        {...input}
        style={[kit.input, input.style]}
      />
    </View>
  );
}
export function Toggle(props: {
  title: string;
  detail?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <View style={kit.row}>
      <View style={kit.titles}>
        <Label>{props.title}</Label>
        {!!props.detail && <Label style={kit.small}>{props.detail}</Label>}
      </View>
      <Switch
        aria-label={props.title}
        value={props.value}
        disabled={props.disabled}
        trackColor={{ true: color.button, false: color.edge }}
        onValueChange={props.onChange}
      />
    </View>
  );
}
export function Problem({ children }: { children: string }) {
  if (!children) return null;
  return (
    <Text role="alert" style={kit.problem}>
      {children}
    </Text>
  );
}
/** A row that opens something or picks it. */
export function Row(props: {
  title: string;
  detail?: ReactNode;
  value?: string;
  selected?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  children?: ReactNode;
}) {
  return (
    <Pressable
      role="button"
      aria-selected={props.selected}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      style={press([kit.row, props.selected && kit.selected])}
    >
      <View style={kit.titles}>
        <Label lines={1}>{props.title}</Label>
        {typeof props.detail === "string" ? (
          <Label style={kit.small}>{props.detail}</Label>
        ) : (
          props.detail
        )}
      </View>
      {props.value !== undefined && (
        <Label style={kit.value} lines={1}>
          {props.value}
        </Label>
      )}
      {props.children}
    </Pressable>
  );
}
export function Sheet(props: { title: string; close: () => void; children: ReactNode }) {
  return (
    <Modal transparent animationType="fade" onRequestClose={props.close}>
      <View style={kit.sheetRoom}>
        <Pressable style={StyleSheet.absoluteFill} aria-label="Close" onPress={props.close} />
        <SafeAreaView edges={["bottom"]} style={kit.sheet}>
          <Text style={kit.sheetTitle} role="heading">
            {props.title}
          </Text>
          <ScrollView keyboardShouldPersistTaps="handled">{props.children}</ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}
export type Choice<T> = { value: T; title: string; detail?: string };
/** A setting with its value, which opens a list to pick from. */
export function Pick<T extends string>(props: {
  title: string;
  value: T;
  choices: Choice<T>[];
  onPick: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = props.choices.find(({ value }) => value === props.value);
  return (
    <>
      <Row title={props.title} value={current?.title ?? props.value} onPress={() => setOpen(true)} />
      {open && (
        <Sheet title={props.title} close={() => setOpen(false)}>
          {props.choices.map(({ value, title, detail }) => (
            <Row
              key={value}
              title={title}
              detail={detail}
              selected={value === props.value}
              onPress={() => {
                setOpen(false);
                props.onPick(value);
              }}
            />
          ))}
        </Sheet>
      )}
    </>
  );
}

export const kit = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bar },
  body: { flex: 1, backgroundColor: color.bg },
  page: { padding: 16, gap: 14, maxWidth: 640, width: "100%", alignSelf: "center" },
  text: { color: color.fg, fontSize: 16, lineHeight: 22 },
  small: { color: color.muted, fontSize: 13, lineHeight: 18 },
  empty: { color: color.muted, padding: 24, textAlign: "center" },
  caption: { paddingHorizontal: 16, paddingVertical: 6 },
  /** What is filled in on a sheet. */
  form: { gap: 12, paddingHorizontal: 16, paddingBottom: 12 },
  quiet: { backgroundColor: "transparent", paddingHorizontal: 10 },
  header: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    gap: 4,
    backgroundColor: color.bar,
  },
  back: {
    width: TOUCH,
    height: TOUCH,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  chevron: {
    width: 10,
    height: 10,
    borderLeftWidth: 2,
    borderBottomWidth: 2,
    borderColor: color.muted,
    marginHorizontal: 4,
  },
  titlePress: {
    flex: 1,
    minHeight: TOUCH,
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  titles: { flex: 1, minWidth: 0, justifyContent: "center" },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  title: { color: color.fg, fontSize: 17, fontWeight: "600", flexShrink: 1 },
  pressed: { backgroundColor: color.pressed },
  button: {
    minHeight: TOUCH,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: color.raised,
    alignItems: "center",
    justifyContent: "center",
  },
  main: { backgroundColor: color.button },
  disabled: { opacity: 0.45 },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "500" },
  field: { gap: 6 },
  input: {
    minHeight: TOUCH,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: color.inputEdge,
    backgroundColor: color.raised,
    color: color.fg,
    // Below 16, iOS browsers zoom in on focus.
    fontSize: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  problem: { color: color.negative, fontSize: 15, lineHeight: 21 },
  row: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  selected: { backgroundColor: "#263e63" },
  value: { color: color.muted, maxWidth: "60%" },
  sheetRoom: { flex: 1, justifyContent: "flex-end", backgroundColor: "#000a" },
  sheet: {
    maxHeight: "80%",
    backgroundColor: color.bar,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 8,
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
  },
  sheetTitle: { color: color.muted, fontSize: 14, padding: 16 },
});
