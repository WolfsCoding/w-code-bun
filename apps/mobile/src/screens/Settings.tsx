import { useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, Switch, View } from "react-native";
import type { Computer } from "../core/computers";
import { privacyOf, shown } from "../core/link";
import type { Phone } from "../core/phone";
import { Button, Header, kit, Label, Problem, useWork } from "../ui/kit";
import { color } from "../ui/theme";

const ways = {
  https: "Encrypted with https",
  tailnet: "Encrypted by Tailscale",
  relay: "Through a relay, encrypted",
  open: "Not encrypted",
};
function OneComputer({
  phone,
  computer,
  isOpen,
}: {
  phone: Phone;
  computer: Computer;
  isOpen: boolean;
}) {
  const { alertMode } = useSyncExternalStore(phone.watch, phone.get);
  const [asks, setAsks] = useState(false);
  const { busy, problem, run } = useWork();
  const privacy = privacyOf(computer);
  return (
    <View style={styles.card}>
      <Label style={styles.name}>{computer.label}</Label>
      <Label style={kit.small}>{shown(computer)}</Label>
      <Label style={[kit.small, { color: privacy === "open" ? color.warning : color.positive }]}>
        {ways[privacy]}
      </Label>
      {isOpen ? (
        <View style={styles.line}>
          <View style={styles.words}>
            <Label>Alerts</Label>
            <Label style={kit.small}>
              {alertMode === "off"
                ? "This phone is ready. Turn on Phone alerts on the computer too, under Sharing & access."
                : "When an agent finishes, fails or needs an answer."}
            </Label>
          </View>
          <Switch
            aria-label={"Alerts from " + computer.label}
            value={!!computer.alerts}
            disabled={busy}
            trackColor={{ true: color.button, false: color.edge }}
            onValueChange={(on) => run(() => phone.setAlerts(on))}
          />
        </View>
      ) : (
        <Button onPress={() => phone.select(computer.id)}>Open</Button>
      )}
      <Problem>{problem}</Problem>
      {asks ? (
        <View style={styles.line}>
          <Button style={styles.half} onPress={() => setAsks(false)}>
            Keep
          </Button>
          <Button
            kind="danger"
            style={styles.half}
            disabled={busy}
            onPress={() => run(() => phone.signOut(computer.id))}
          >
            Remove
          </Button>
        </View>
      ) : (
        <Button kind="danger" onPress={() => setAsks(true)}>
          Remove from this phone
        </Button>
      )}
    </View>
  );
}
export function Settings({ phone }: { phone: Phone }) {
  const { computers, session, notice } = useSyncExternalStore(phone.watch, phone.get);
  return (
    <View style={kit.body}>
      <Header title="Settings" back={phone.back} />
      <ScrollView contentContainerStyle={kit.page}>
        <Problem>{notice}</Problem>
        {computers.map((computer) => (
          <OneComputer
            key={computer.id}
            phone={phone}
            computer={computer}
            isOpen={session?.computer.id === computer.id}
          />
        ))}
        <Button kind="main" onPress={() => phone.go({ name: "pair" })}>
          Add a computer
        </Button>
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  card: { backgroundColor: color.bar, borderRadius: 12, padding: 16, gap: 8 },
  name: { fontSize: 18, fontWeight: "600" },
  line: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  words: { flex: 1 },
  half: { flex: 1 },
});
