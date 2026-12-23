import { StatusBar } from "expo-status-bar";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, BackHandler } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { openPhone, type Route } from "./core/phone";
import type { Session } from "./core/session";
import { alerts } from "./platform/alerts";
import { deviceName, platform } from "./platform/device";
import { vault } from "./platform/vault";
import { Changes } from "./screens/Changes";
import { Conversation } from "./screens/Conversation";
import { NewThread } from "./screens/NewThread";
import { Pair } from "./screens/Pair";
import { Settings } from "./screens/Settings";
import { Threads } from "./screens/Threads";
import { Screen } from "./ui/kit";

const phone = openPhone({ vault, platform, alerts, name: deviceName });

function Open({ route, session }: { route: Route; session: Session }) {
  const view = useSyncExternalStore(session.watch, session.get);
  const props = { phone, session, view };
  switch (route.name) {
    case "thread":
      return <Conversation key={route.id} {...props} id={route.id} />;
    case "changes":
      return <Changes key={route.id} {...props} id={route.id} />;
    case "new":
      return <NewThread {...props} />;
    default:
      return <Threads {...props} />;
  }
}
export function App() {
  const { loaded, session, stack } = useSyncExternalStore(phone.watch, phone.get);
  const route = stack[stack.length - 1];
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", phone.back);
    const state = AppState.addEventListener("change", (now) => {
      if (now === "active") phone.resume();
      // "inactive" is a glance at the notifications or the app switcher.
      else if (now === "background") phone.pause();
    });
    return () => {
      back.remove();
      state.remove();
    };
  }, []);
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Screen>
        {!loaded ? null : route.name === "settings" ? (
          <Settings phone={phone} />
        ) : route.name === "pair" || !session ? (
          <Pair phone={phone} />
        ) : (
          <Open key={session.computer.id} route={route} session={session} />
        )}
      </Screen>
    </SafeAreaProvider>
  );
}
