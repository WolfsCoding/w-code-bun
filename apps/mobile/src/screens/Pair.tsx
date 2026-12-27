import { useState, useSyncExternalStore } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { lookUp } from "../core/computers";
import { privacyOf, readLink, readTyped, shown, type PairingLink } from "../core/link";
import type { Phone } from "../core/phone";
import { platform } from "../platform/device";
import { Button, Field, Header, kit, Label, Problem, useWork } from "../ui/kit";
import { color } from "../ui/theme";
import { Scanner } from "./Scanner";

const words = {
  https: "Encrypted with https.",
  tailnet: "Encrypted by Tailscale.",
  relay: "Encrypted from this phone to the computer. The relay cannot read it.",
  open: "This connection is not encrypted. Anyone on the same network can read what you send and take over this phone's access, which can run commands on the computer. Use it only on a network you trust. Tailscale or a relay keeps it private.",
};

export function Pair({ phone }: { phone: Phone }) {
  const { notice, stack } = useSyncExternalStore(phone.watch, phone.get);
  const [scans, setScans] = useState(false);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [found, setFound] = useState<{ link: PairingLink; label: string }>();
  const { busy, problem, run } = useWork();
  const look = (read: () => PairingLink) =>
    run(async () => {
      const link = read();
      setFound({ link, label: await lookUp(link, platform) });
    });
  const privacy = found && privacyOf(found.link);
  return (
    <KeyboardAvoidingView style={kit.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Header title="Connect to a computer" back={stack.length > 1 ? phone.back : undefined} />
      <ScrollView contentContainerStyle={kit.page} keyboardShouldPersistTaps="handled">
        <Problem>{notice}</Problem>
        {found && privacy ? (
          <>
            <Label style={styles.name}>{found.label}</Label>
            <Label style={kit.small}>{shown(found.link)}</Label>
            <View style={privacy === "open" && styles.warning}>
              <Label style={{ color: privacy === "open" ? color.warning : color.positive }}>
                {words[privacy]}
              </Label>
            </View>
            <Problem>{problem}</Problem>
            {busy && (
              <Label style={kit.small}>
                If approval is required, confirm the code ending in {found.link.code.slice(-4)} in
                Sharing &amp; access on the computer.
              </Label>
            )}
            <Button kind="main" disabled={busy} onPress={() => run(() => phone.add(found.link))}>
              {busy ? "Connecting…" : privacy === "open" ? "Connect without encryption" : "Connect"}
            </Button>
            <Button disabled={busy} onPress={() => setFound(undefined)}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Label style={{ color: color.muted }}>
              On the computer, open Settings, then Sharing &amp; access, and choose Create link.
            </Label>
            {scans ? (
              <Scanner
                onCode={(text) => {
                  setScans(false);
                  void look(() => readLink(text));
                }}
              />
            ) : (
              <Button kind="main" onPress={() => setScans(true)}>
                Scan the code
              </Button>
            )}
            <Label style={[kit.small, styles.or]}>or type it</Label>
            <Field
              label="Address or pairing link"
              value={address}
              onChangeText={setAddress}
              placeholder="192.168.1.20:4173"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              inputMode="url"
            />
            <Field
              label="Code"
              value={code}
              onChangeText={setCode}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
            />
            <Problem>{problem}</Problem>
            <Button
              disabled={busy || !address.trim()}
              onPress={() => look(() => readTyped(address, code))}
            >
              {busy ? "Looking…" : "Continue"}
            </Button>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  name: { fontSize: 24, lineHeight: 30, fontWeight: "600" },
  warning: { borderWidth: 1, borderColor: color.warning, borderRadius: 10, padding: 12 },
  or: { textAlign: "center" },
});
