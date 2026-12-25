import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { placesOf, type Place } from "../core/places";
import type { Open, Phone } from "../core/phone";
import { Button, Header, kit, Label, Row, Sheet, type Choice } from "../ui/kit";
import { color } from "../ui/theme";

/** The project whose lists were open last, for as long as the app runs. */
let last = "";

type Item = { key: string; title: string; detail?: string };
/** A page about one of several things, which its header switches. */
function Switched(props: {
  phone: Phone;
  title: string;
  of: "project" | "computer";
  items: Item[];
  now?: Item;
  pick: (key: string) => void;
  children: ReactNode;
}) {
  const { title, of, items, now } = props;
  const [asks, setAsks] = useState(false);
  return (
    <View style={kit.body}>
      <Header
        title={title}
        titleLabel={title + ", switch " + of}
        detail={
          <Label style={kit.small} lines={1}>
            {now?.title ?? ""}
          </Label>
        }
        back={props.phone.back}
        onTitle={items.length > 1 ? () => setAsks(true) : undefined}
      />
      {now ? (
        <View key={now.key} style={kit.body}>
          {props.children}
        </View>
      ) : (
        <Label style={kit.empty}>{`No ${of} is connected.`}</Label>
      )}
      {asks && (
        <Sheet title={of === "project" ? "Project" : "Computer"} close={() => setAsks(false)}>
          {items.map(({ key, title, detail }) => (
            <Row
              key={key}
              title={title}
              detail={detail}
              selected={key === now?.key}
              onPress={() => {
                props.pick(key);
                setAsks(false);
              }}
            />
          ))}
        </Sheet>
      )}
    </View>
  );
}
/** A list of something a project has. */
export function PlacePage(props: {
  phone: Phone;
  title: string;
  children: (place: Place) => ReactNode;
}) {
  const { phone, title } = props;
  const open = useSyncExternalStore(phone.all.watch, phone.all.get);
  const { only } = useSyncExternalStore(phone.watch, phone.get);
  const places = useMemo(() => placesOf(open), [open]);
  const [picked, setPicked] = useState(last);
  const place =
    places.find(({ key }) => key === picked) ??
    places.find(({ session }) => session.computer.id === only) ??
    places[0];
  return (
    <Switched
      {...{ phone, title }}
      of="project"
      items={places.map(({ key, title, root }) => ({ key, title, detail: root }))}
      now={place}
      pick={(key) => setPicked((last = key))}
    >
      {place && props.children(place)}
    </Switched>
  );
}
/** Something a computer has once, for all of its projects. */
export function ComputerPage(props: {
  phone: Phone;
  title: string;
  children: (open: Open) => ReactNode;
}) {
  const { phone, title } = props;
  const all = useSyncExternalStore(phone.all.watch, phone.all.get);
  const { only } = useSyncExternalStore(phone.watch, phone.get);
  const [picked, setPicked] = useState(only);
  const items = all.map(({ session: { computer } }) => ({ key: computer.id, title: computer.label }));
  const at = Math.max(
    0,
    items.findIndex(({ key }) => key === picked),
  );
  return (
    <Switched {...{ phone, title, items }} of="computer" now={items[at]} pick={setPicked}>
      {all[at] && props.children(all[at])}
    </Switched>
  );
}

export function SearchBar(props: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  children?: ReactNode;
}) {
  return (
    <View style={styles.search}>
      <TextInput
        aria-label={props.label}
        placeholder={props.label}
        placeholderTextColor={color.muted}
        value={props.value}
        onChangeText={props.onChange}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        style={[kit.input, styles.input]}
      />
      {!!props.value && (
        <Button style={kit.quiet} onPress={() => props.onChange("")}>
          Clear
        </Button>
      )}
      {props.children}
    </View>
  );
}
/** Opens a sheet with what a list can be limited to. It stays open for a second pick. */
export function FilterButton({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button style={kit.quiet} onPress={() => setOpen(true)}>
        Filter
      </Button>
      {open && (
        <Sheet title="Show" close={() => setOpen(false)}>
          {children}
          <Button style={kit.quiet} onPress={() => setOpen(false)}>
            Done
          </Button>
        </Sheet>
      )}
    </>
  );
}
export function Choices<T extends string>(props: {
  title?: string;
  choices: Choice<T>[];
  value: T;
  onPick: (value: T) => void;
}) {
  return (
    <>
      {props.title && <Label style={kit.sheetTitle}>{props.title}</Label>}
      {props.choices.map(({ value, title }) => (
        <Row
          key={value}
          title={title}
          selected={value === props.value}
          onPress={() => props.onPick(value)}
        />
      ))}
    </>
  );
}
export const titleOf = <T,>(choices: Choice<T>[], value: T) =>
  choices.find((choice) => choice.value === value)?.title;
const styles = StyleSheet.create({
  search: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 4,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
  },
  input: { flex: 1 },
});
