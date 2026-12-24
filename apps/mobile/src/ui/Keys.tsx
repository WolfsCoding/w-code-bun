import type { Ref } from "react";
import { Platform, Pressable, StyleSheet, TextInput, type TextInputInstance } from "react-native";
import { kit, Label, press } from "./kit";
import { TOUCH } from "./theme";

/**
 * Hears the phone's keyboard for something that shows by itself what is typed. `text` is what
 * stands in it, which the caller empties once it does not belong to what comes next.
 */
export function KeyField(props: {
  label: string;
  ref: Ref<TextInputInstance>;
  text: string;
  autoFocus?: boolean;
  onText: (text: string) => void;
  onEnter: () => void;
  /** Backspace with nothing left in the field. */
  onErase: () => void;
}) {
  return (
    <TextInput
      ref={props.ref}
      aria-label={props.label}
      autoFocus={props.autoFocus}
      value={props.text}
      onChangeText={props.onText}
      onSubmitEditing={props.onEnter}
      onKeyPress={({ nativeEvent }) => {
        if (nativeEvent.key === "Backspace" && !props.text) props.onErase();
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
  );
}
export function showKeyboard(field: TextInputInstance | null) {
  // Android keeps the focus of a keyboard that was put away.
  field?.blur();
  field?.focus();
}
export function Cap(props: {
  label: string;
  title: string;
  isOn?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      role="button"
      aria-label={props.label}
      aria-pressed={props.isOn}
      aria-disabled={props.disabled}
      disabled={props.disabled}
      onPress={props.onPress}
      style={press([styles.key, props.isOn && kit.main, props.disabled && kit.disabled])}
    >
      <Label>{props.title}</Label>
    </Pressable>
  );
}
const styles = StyleSheet.create({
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
