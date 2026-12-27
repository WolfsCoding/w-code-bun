import { StatusBar } from "expo-status-bar";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, BackHandler, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { openPhone, type Route } from "./core/phone";
import type { Session } from "./core/session";
import { alerts } from "./platform/alerts";
import { deviceName, platform } from "./platform/device";
import { vault } from "./platform/vault";
import { Browser } from "./screens/Browser";
import { Changes } from "./screens/Changes";
import { Conversation } from "./screens/Conversation";
import { EditTask } from "./screens/EditTask";
import { Files, FileView } from "./screens/Files";
import { Issue } from "./screens/Issue";
import { Issues } from "./screens/Issues";
import { NewThread } from "./screens/NewThread";
import { Pair } from "./screens/Pair";
import { Pull } from "./screens/Pull";
import { Pulls } from "./screens/Pulls";
import { Settings } from "./screens/Settings";
import { Shells, ShellScreen } from "./screens/Shell";
import { Task, Tasks } from "./screens/Tasks";
import { Threads } from "./screens/Threads";
import { Usage } from "./screens/Usage";
import { Header, kit, Label } from "./ui/kit";
import { Screen } from "./ui/Screen";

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
    case "shells":
      return <Shells {...props} id={route.id} />;
    case "browser":
      return <Browser {...props} id={route.id} />;
    case "shell":
      return <ShellScreen {...props} shell={route.shell} />;
    case "files":
      return <Files {...props} id={route.id} path={route.path} />;
    case "file":
      return <FileView {...props} id={route.id} path={route.path} line={route.line} />;
    case "task":
      return <Task {...props} id={route.id} />;
    case "editTask":
      return <EditTask {...props} id={route.id} />;
    case "pull":
    case "issue": {
      const { project } = route;
      const root = view.projects.find(({ id }) => id === project)?.root;
      if (!root)
        return (
          <View style={kit.body}>
            <Header title={route.name === "pull" ? "Pull request" : "Issue"} back={phone.back} />
            <Label style={kit.empty}>
              {view.info ? "Its project is not open on the computer any more." : "Connecting…"}
            </Label>
          </View>
        );
      const place = { phone, session, project, root };
      return route.name === "pull" ? (
        <Pull {...place} pull={route.ref} />
      ) : (
        <Issue {...place} issue={route.ref} />
      );
    }
  }
}
function Shown({ route, sessions }: { route: Route; sessions: Session[] }) {
  if (route.name === "settings") return <Settings phone={phone} />;
  if (route.name === "pair" || !sessions.length) return <Pair phone={phone} />;
  if (route.name === "new") return <NewThread phone={phone} host={route.host} about={route.about} />;
  if (route.name === "pulls") return <Pulls phone={phone} />;
  if (route.name === "issues") return <Issues phone={phone} />;
  if (route.name === "tasks") return <Tasks phone={phone} />;
  if (route.name === "usage") return <Usage phone={phone} />;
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
      <Screen depth={stack.length}>{loaded && <Shown route={route} sessions={sessions} />}</Screen>
    </SafeAreaProvider>
  );
}
