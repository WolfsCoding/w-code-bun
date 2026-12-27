import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { Screen } from "electrobun/main/native";
import { openPath } from "electrobun/main/utils";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { ProfileInUse } from "@w-code/server";
import { desktopAccount } from "@w-code/server/system/desktopAccount";
import { sweepServerFolders } from "@w-code/agents/mcp";
import { HostControl } from "@w-code/remote/control";
import { MachinePolicy, PolicyError } from "@w-code/policy/read";
import { EditorLauncher } from "@w-code/launch";
import { DesktopHosts, takeProfile } from "./lifecycle";
import { DesktopError, native } from "./nativeEffect";
import { desktopPolicyLayer } from "./policy";
import { openDesktopUpdates } from "./updates";
import { showMessageBox } from "./dialogs";
import { windowPlacement } from "./placement";
import { openRemoteWindow } from "./remoteWindow";
import { openWorkbench } from "./workbench";

const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
const bundled = join(dirname(process.execPath), "../Resources/app/web");
const database = join(profile, "state.sqlite");
const folder = process.env.WCB_FOLDER ? resolve(process.env.WCB_FOLDER) : undefined;

// Electrobun must finish loading this module once the first window opens.
// The native close callback owns the remaining lifetime of the app.
const lifetime = Scope.makeUnsafe();
const shutdown = () => {
  void Effect.runPromise(Scope.close(lifetime, Exit.void)).catch(console.error);
};

const start = Effect.gen(function* () {
  yield* native(() => mkdirSync(profile, { recursive: true, mode: 0o700 }));
  yield* native(() => sweepServerFolders());
  const windows =
    process.platform === "win32"
      ? yield* Effect.tryPromise({ try: () => import("./windows"), catch: DesktopError.from })
      : null;
  yield* native(() => windows?.setAppIdentity());
  const placement = windowPlacement(profile, () => Screen.getAllDisplays().map(({ bounds }) => bounds));

  const services = yield* Layer.build(
    Layer.mergeAll(desktopPolicyLayer, HostControl.layer(profile), EditorLauncher.layer(openPath)),
  );
  return yield* Effect.gen(function* () {
    const { policy } = yield* MachinePolicy;
    const target = yield* takeProfile(() => desktopAccount(profile, bundled, database));
    if (target.kind === "shown") return "shown" as const;

    // Install the host finalizers after the account, so the hosts close first.
    const hosts = Context.get(yield* Layer.build(DesktopHosts.layer), DesktopHosts);
    const updates =
      policy?.limits.updates === false
        ? undefined
        : yield* openDesktopUpdates(profile, hosts.running, undefined, policy?.limits.allowNightly);
    if (updates) yield* updates.service.installAtStart;
    if (target.kind === "remote") {
      const control = yield* HostControl;
      if (folder) yield* control("project", folder);
      const win = yield* native(() =>
        placement.open((frame) => openRemoteWindow(target.url, "W Code Bun", bundled, frame)),
      );
      win.on("close", shutdown);
      return;
    }
    yield* openWorkbench({
      profile,
      bundled,
      database,
      folder,
      placement,
      windows,
      account: target.account,
      updates: updates?.updater,
      shutdown,
    }).pipe(Effect.provideService(DesktopHosts, hosts));
  }).pipe(Effect.provideContext(services));
}).pipe(
  Scope.provide(lifetime),
  Effect.onError((cause) => Scope.close(lifetime, Exit.failCause(cause))),
);

try {
  if ((await Effect.runPromise(start)) === "shown") {
    shutdown();
    process.exit(0);
  }
} catch (error) {
  if (!(error instanceof ProfileInUse || error instanceof PolicyError)) throw error;
  console.error(error.message);
  if (process.env.WCB_VERIFY !== "1")
    await showMessageBox({ type: "info", title: "W Code Bun", message: error.message });
  process.exit(1);
}
