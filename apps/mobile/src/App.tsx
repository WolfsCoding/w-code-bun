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
import { Files, FileView } from "./screens/Files";
import { NewThread } from "./screens/NewThread";
import { Pair } from "./screens/Pair";
import { Settings } from "./screens/Settings";
import { Threads } from "./screens/Threads";
import { Screen } from "./ui/kit";

const phone = openPhone({ vault, platform, alerts, name: deviceName });

type OfComputer = Extract<Route, { host: string }>;
/** A screen that shows something of one computer. */
function Open({ route, session }: { route: OfComputer; session: Session }) {
  const view = useSyncExternalStore(session.watch, session.get);
  const props = { phone, session, view };
  switch (route.name) {
    case "thread":
      return <Conversation {...props} id={route.id} message={route.message} />;
    case "changes":
      return <Changes {...props} id={route.id} />;
    case "files":
      return <Files {...props} id={route.id} path={route.path} />;
    case "file":
      return <FileView {...props} id={route.id} path={route.path} line={route.line} />;
  }
}
function Shown({ route, sessions }: { route: Route; sessions: Session[] }) {
  if (route.name === "settings") return <Settings phone={phone} />;
  if (route.name === "pair" || !sessions.length) return <Pair phone={phone} />;
  if (route.name === "new") return <NewThread phone={phone} />;
  const session = "host" in route && sessions.find(({ computer }) => computer.id === route.host);
  if (!session || !("host" in route)) return <Threads phone={phone} />;
  return <Open key={JSON.stringify(route)} route={route} session={session} />;
}
export function App() {
  const { loaded, sessions, stack } = useSyncExternalStore(phone.watch, phone.get);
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
      <Screen>{loaded && <Shown route={route} sessions={sessions} />}</Screen>
    </SafeAreaProvider>
  );
}
