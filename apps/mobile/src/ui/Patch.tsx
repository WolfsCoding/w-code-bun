import { ScrollView, StyleSheet, Text, View } from "react-native";
import { parsePatch, type Row } from "../../../workbench/changes/patch";
import { kit, Label } from "./kit";
import { color, mono } from "./theme";

/** More than this is slow to draw and nothing to read on a phone. */
const MOST = 3000;
export type PatchLine = { line: number; side: "left" | "right"; text: string };

/** A diff of one file. With `onLine`, a tap on a line picks it. */
export function Patch({ patch, onLine }: { patch: string; onLine?: (line: PatchLine) => void }) {
  const { rows, metadata } = parsePatch(patch, false);
  if (!rows.length)
    return <Label style={kit.empty}>{metadata.join("\n") || "Nothing to show for this file."}</Label>;
  function line({ left, hunk }: Row, i: number) {
    const number = left?.next ?? left?.old;
    const pick =
      onLine && left && number !== undefined
        ? () => onLine({ line: number, side: left.sign === "-" ? "left" : "right", text: left.text })
        : undefined;
    return (
      <Text
        key={i}
        onPress={pick}
        role={pick && "button"}
        style={[
          styles.code,
          hunk !== undefined && styles.hunk,
          left?.sign === "+" && styles.added,
          left?.sign === "-" && styles.removed,
        ]}
      >
        {hunk ?? `${String(number ?? "").padStart(4)} ${left?.sign} ${left?.text}`}
      </Text>
    );
  }
  return (
    <ScrollView>
      <ScrollView horizontal contentContainerStyle={styles.patch}>
        <View style={styles.lines}>
          {rows.slice(0, MOST).map(line)}
          {rows.length > MOST && <Label style={kit.empty}>The rest is on the computer.</Label>}
        </View>
      </ScrollView>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  patch: { minWidth: "100%", paddingVertical: 8 },
  lines: { minWidth: "100%" },
  code: { color: color.fg, fontFamily: mono, fontSize: 12, lineHeight: 18, paddingHorizontal: 10 },
  hunk: { color: color.muted, backgroundColor: color.bar },
  added: { backgroundColor: color.added },
  removed: { backgroundColor: color.removed },
});
