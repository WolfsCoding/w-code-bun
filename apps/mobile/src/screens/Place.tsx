import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { placesOf, type Place } from "../core/places";
import type { Phone } from "../core/phone";
import { Button, Header, kit, Label, Row, Sheet, type Choice } from "../ui/kit";
import { color } from "../ui/theme";

/** The project whose lists were open last, for as long as the app runs. */
let last = "";

/** A list of something a project has, with the project to pick in the header. */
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
  const [asks, setAsks] = useState(false);
  const place =
    places.find(({ key }) => key === picked) ??
    places.find(({ session }) => session.computer.id === only) ??
    places[0];
  return (
    <View style={kit.body}>
      <Header
        title={title}
        titleLabel={title + ", switch project"}
        detail={
          <Label style={kit.small} lines={1}>
            {place?.title ?? ""}
          </Label>
        }
        back={phone.back}
        onTitle={places.length > 1 ? () => setAsks(true) : undefined}
      />
      {place ? (
        <View key={place.key} style={kit.body}>
          {props.children(place)}
        </View>
      ) : (
        <Label style={kit.empty}>No project of a connected computer is open.</Label>
      )}
      {asks && (
        <Sheet title="Project" close={() => setAsks(false)}>
          {places.map(({ key, title, root }) => (
            <Row
              key={key}
              title={title}
              detail={root}
              selected={key === place.key}
              onPress={() => {
                setPicked((last = key));
                setAsks(false);
              }}
            />
          ))}
        </Sheet>
      )}
    </View>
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
