import "./insecure";
import type { Job, Methods, OutputFrame, WireEvent, WorkspaceMethods } from "@w-code/contracts";
import type { TerminalRequest, TerminalSize } from "@w-code/contracts/terminal";
import { serveProjectFiles } from "@w-code/editor/language/services";
import { alive } from "@w-code/contracts/calls";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { keepConnected, noAnswer } from "./connection";
import {
  callEffect,
  callInEffect,
  invalidResponse,
  json,
  post,
  transportLayer,
  uploadFile,
} from "./transport";
import { followOutputEffect, followTurnEffect, runTurn } from "./turns";

/** Names this load of the page to the host, which keeps apart what each page has. */
const page = crypto.randomUUID();
const token =
  location.hash.slice(1) || sessionStorage.getItem("session") || localStorage.getItem("device");
if (token) {
  if (token !== localStorage.getItem("device")) sessionStorage.setItem("session", token);
  history.replaceState(null, "", location.pathname + location.search);
}
// The editor's language services read a workspace's files in a worker, with this session's access.
serveProjectFiles({
  url: location.origin + "/api/sourceFiles",
  headers: { authorization: "Bearer " + token },
});
// A browser cannot send an Authorization header with a WebSocket.
const protocols = ["w-code", token || "none"];
let signingOut = false;
/** Forgets a paired device's session, which has ended, and asks for a new code. */
function signedOut() {
  // Each socket and each open request says so.
  if (signingOut) return;
  signingOut = true;
  sessionStorage.removeItem("session");
  localStorage.removeItem("device");
  location.replace("/pair");
}

export const runtime = ManagedRuntime.make(
  transportLayer({
    page,
    token,
    signedOut,
    open: () => new WebSocket("/api/calls?page=" + page, protocols),
    fetch: (url, options) => fetch(url, options),
    reload: () => location.reload(),
  }),
);

export function signOut() {
  return Effect.runPromise(
    Effect.tryPromise((signal) =>
      fetch("/sign-out", { method: "POST", headers: { authorization: "Bearer " + token }, signal }),
    ).pipe(Effect.map(signedOut)),
  );
}
/** Fires a "change" event when `listen` hears of one, for what is not part of the saved state. */
export const hostChanges = new EventTarget();
export function observeHost(refresh: () => void) {
  hostChanges.addEventListener("change", refresh);
  refresh();
  return () => hostChanges.removeEventListener("change", refresh);
}
/** How often the page asks whether the host is there. A dead connection can look open for minutes. */
const BEAT = 15_000;
/** Calls `apply` when another page changed something, and after every new connection. */
export function listen(apply: () => void) {
  const changed = () => {
    apply();
    hostChanges.dispatchEvent(new Event("change"));
  };

  return keepConnected(
    () => new WebSocket("/api/live?page=" + page, protocols),
    (code) => {
      if (code === 4001) signedOut();
      // The host restarted or forgot this page. What it saved is there after a load.
      else if (code === 4002) location.reload();
      else return false;
      return true;
    },
    (socket) => {
      let asked = false;
      socket.onopen = changed;
      socket.onmessage = ({ data }) => {
        asked = false;
        if (data !== alive) changed();
      };
      return Effect.forever(
        Effect.sleep(BEAT).pipe(
          Effect.map(() => {
            if (socket.readyState !== WebSocket.OPEN) return;
            if (asked) return noAnswer();
            asked = true;
            socket.send(alive);
          }),
        ),
      );
    },
  );
}
type FirstFrame<T extends TerminalRequest["type"]> = Omit<
  Extract<TerminalRequest, { type: T }>,
  "token" | keyof TerminalSize
>;
/** Opens a shell, or attaches to one the host still runs. It outlives the socket until `end`. */
export function connectTerminal(
  first: FirstFrame<"open"> | FirstFrame<"attach">,
  size: () => TerminalSize,
) {
  const socket = new WebSocket("/api/terminal", protocols);
  socket.binaryType = "arraybuffer";
  const send = (request: TerminalRequest) => socket.send(JSON.stringify(request));
  let pending = "";
  function input(data: string) {
    if (socket.readyState === WebSocket.CONNECTING) pending += data;
    if (socket.readyState !== WebSocket.OPEN) return;
    // Keep pasted text below the frame limit, including JSON escaping and surrogate pairs.
    for (let start = 0; start < data.length;) {
      let end = Math.min(start + 65536, data.length);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
      send({ type: "input", data: data.slice(start, end) });
      start = end;
    }
  }
  socket.onopen = () => {
    if (first.type === "open") send({ ...first, token: token ?? "", ...size() });
    else send({ ...first, token: token ?? "" });
    if (pending) input(pending);
    pending = "";
  };
  return {
    socket,
    input,
    resize() {
      if (socket.readyState === WebSocket.OPEN) send({ type: "resize", ...size() });
    },
    clear() {
      if (socket.readyState === WebSocket.OPEN) send({ type: "clear" });
    },
    end() {
      if (socket.readyState === WebSocket.OPEN) send({ type: "end" });
      // An exited shell has no socket. The host still keeps what it printed.
      else void call("endTerminal", first.id).catch(() => {});
    },
  };
}
/** The token goes in the first message, where no log or address keeps it. */
export function connectBrowser() {
  const socket = new WebSocket("/api/browser", protocols);
  socket.binaryType = "arraybuffer";
  socket.onopen = () =>
    socket.send(JSON.stringify({ type: "open", token: token ?? "", scale: devicePixelRatio }));
  return socket;
}

export function copyToHost(file: File, copied: (bytes: number) => void) {
  return runtime.runPromise(uploadFile(file, copied));
}
export function call<M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
  name: M,
  ...args: Parameters<Methods[M]>
): Promise<ReturnType<Methods[M]>> {
  return runtime.runPromise(callEffect(name, ...args));
}
export function nextEvents<M extends "taskEvents" | "agentEvents">(
  name: M,
  seen: number,
  signal: AbortSignal,
): Promise<ReturnType<Methods[M]>> {
  return runtime.runPromise(json<ReturnType<Methods[M]>>(name, [seen]), { signal });
}
export const browserDownload = (id: string) => runtime.runPromise(post("browserDownload", [id]));
export const deviceFrame = (id: string) =>
  runtime.runPromise(
    post("deviceFrame", [id]).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({ try: () => response.blob(), catch: invalidResponse }),
      ),
    ),
  );
export const deviceVideo = (id: string) =>
  runtime.runPromise(post("deviceVideo", [id]).pipe(Effect.map((response) => response.body!)));
export const guestFile = (id: string) =>
  runtime.runPromise(
    post("guestFile", [id]).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({ try: () => response.arrayBuffer(), catch: invalidResponse }),
      ),
    ),
  );
export function callIn<M extends keyof WorkspaceMethods>(
  root: string,
  name: M,
  ...args: Parameters<WorkspaceMethods[M]>
): Promise<ReturnType<WorkspaceMethods[M]>> {
  const local = runtime.runPromise(callInEffect(root, name, ...args));
  if (
    ![
      "pulls",
      "pull",
      "pullLinks",
      "pullFiles",
      "pullCommits",
      "pullViewed",
      "pullOptions",
      "pullReactions",
      "pullAction",
    ].includes(name)
  )
    return local;
  return local.catch(async (error) => {
    if (
      !/unauthorized|forbidden|permission denied|access denied|not authenticated|sign in|not logged in|\b(401|403)\b/i.test(
        error.message,
      )
    )
      throw error;
    try {
      return (await call("sharedPull", root, name, args)) as ReturnType<WorkspaceMethods[M]>;
    } catch {
      throw error;
    }
  });
}
export function run(job: Job, emit: (event: WireEvent) => void, reconnect: boolean, again: () => void) {
  return runtime.runPromise(runTurn(job, emit, reconnect, again));
}
export function followTurn(
  turn: { workspace: string; id: string; turnId: string },
  show: (event: WireEvent) => void,
  signal: AbortSignal,
) {
  return runtime.runPromise(followTurnEffect(turn, show), { signal });
}
export function followOutput(
  command: { workspace: string; id: string; turnId: string; step: string },
  show: (frame: OutputFrame) => void,
  signal: AbortSignal,
) {
  return runtime.runPromise(followOutputEffect(command, show), { signal });
}
