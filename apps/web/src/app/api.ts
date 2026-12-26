import "./insecure";
import type { Job, Methods, OutputFrame, WireEvent, WorkspaceMethods } from "@w-code/contracts";
import type { TerminalRequest, TerminalSize } from "@w-code/contracts/terminal";
import { serveProjectFiles } from "@w-code/editor/language/services";
import { alive, LONGEST_CALL } from "@w-code/contracts/calls";
import { socketCalls } from "./calls";
import { connected, Disconnected, keepConnected, noAnswer, untilLost } from "./connection";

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
export async function signOut() {
  await fetch("/sign-out", { method: "POST", headers: { authorization: "Bearer " + token } });
  signedOut();
}
/** Fires a "change" event when `listen` hears of one, for what is not part of the saved state. */
export const hostChanges = new EventTarget();
/** How often the page asks whether the host is there. A dead connection can look open for minutes. */
const BEAT = 15_000;
/** Calls `apply` when another page changed something, and after every new connection. */
export function listen(apply: () => void) {
  const changed = () => {
    apply();
    hostChanges.dispatchEvent(new Event("change"));
  };
  function open() {
    const socket = new WebSocket("/api/live?page=" + page, protocols);
    let asked = false;
    const beat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (asked) return noAnswer();
      asked = true;
      socket.send(alive);
    }, BEAT);
    socket.onopen = changed;
    socket.onmessage = ({ data }) => {
      asked = false;
      if (data !== alive) changed();
    };
    socket.addEventListener("close", () => clearInterval(beat));
    return socket;
  }
  return keepConnected(open, (code) => {
    if (code === 4001) signedOut();
    // The host restarted or forgot this page. What it saved is there after a load.
    else if (code === 4002) location.reload();
    else return false;
    return true;
  });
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
const post = (name: string, data: unknown, signal?: AbortSignal) =>
  request(name, JSON.stringify(data), "application/json", signal);
function lost(error?: unknown): never {
  // A request that was stopped on purpose says nothing about the host.
  if (!(error instanceof DOMException && error.name === "AbortError")) noAnswer();
  throw new Disconnected();
}
/** Calls the host answers for as long as something goes on, or once something happens. */
const OPEN_CALLS = new Set([
  "run",
  "follow",
  "commandOutput",
  "taskEvents",
  "agentEvents",
  "cliRun",
  "snapShots",
  "devices",
  "deviceVideo",
]);
// A browser keeps at most six requests to a host open, from all its windows together, and every
// other one waits behind them: files, threads and even Stop.
const MOST_REQUESTS = 4;
/** Long enough for a large thread over a phone's connection. The page then connects and saves again. */
const LONGEST_SAVE = 120_000;
let requests = 0;
const overSocket = socketCalls(() => new WebSocket("/api/calls?page=" + page, protocols));
async function send(name: string, body: BodyInit, type: string, signal?: AbortSignal) {
  if (typeof body === "string" && body.length <= LONGEST_CALL)
    if (OPEN_CALLS.has(name) || requests >= MOST_REQUESTS) {
      const answer = await overSocket(name, body, signal);
      if (answer) return answer;
    }
  requests++;
  const connection = untilLost();
  try {
    return await fetch("/api/" + name, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "Content-Type": type, "x-w-code-page": page },
      body,
      signal: signal ? AbortSignal.any([signal, connection.signal]) : connection.signal,
    });
  } finally {
    requests--;
    connection.stop();
  }
}
async function request(name: string, body: BodyInit, type: string, signal?: AbortSignal) {
  const res = await send(name, body, type, signal).catch(lost);
  // A proxy in between, such as Tailscale Serve, answers for a host that is gone.
  if ([502, 503, 504].includes(res.status)) lost();
  if (res.status === 401) signedOut();
  if (res.status === 409) location.reload();
  if (!res.ok) throw Error((await res.text()) || "Disconnected from workspace");
  return res;
}
/** Copies a file to the host in parts, which its request limit asks for. Returns the copy's path. */
export async function copyToHost(file: File, copied: (bytes: number) => void) {
  const upload = crypto.randomUUID();
  let path = "";
  let offset = 0;
  do {
    const part = file.slice(offset, offset + 8 * 1024 * 1024);
    const query = new URLSearchParams({ upload, name: file.name, offset: String(offset) });
    path = await (await request("attach?" + query, part, "application/octet-stream")).json();
    offset += part.size;
    copied(part.size);
  } while (offset < file.size);
  return path;
}
export async function call<M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
  name: M,
  ...args: Parameters<Methods[M]>
): Promise<ReturnType<Methods[M]>> {
  // Saves go one after the other, so one that is never answered would hold up all that follow.
  const signal = name === "persist" ? AbortSignal.timeout(LONGEST_SAVE) : undefined;
  return (await post(name, args, signal)).json();
}
/** Waits until the host has events after `seen`. Stop it when nobody waits for them any more. */
export async function nextEvents<M extends "taskEvents" | "agentEvents">(
  name: M,
  seen: number,
  signal: AbortSignal,
): Promise<ReturnType<Methods[M]>> {
  return (await post(name, [seen], signal)).json();
}
/** The bytes of a finished download of the built-in browser. */
export const browserDownload = (id: string) => post("browserDownload", [id]);
/** The current screen of a running device as a PNG. */
export const deviceFrame = async (id: string) => (await post("deviceFrame", [id])).blob();
/** The screen of a running device as it changes. See `devices/video.ts` for its form. */
export const deviceVideo = async (id: string) => (await post("deviceVideo", [id])).body!;
/** The bytes of a file a guest sent along. */
export const guestFile = async (id: string) => (await post("guestFile", [id])).arrayBuffer();
/** Calls a method in the workspace with this root. Components reach it through `Workspace.call`. */
export async function callIn<M extends keyof WorkspaceMethods>(
  root: string,
  name: M,
  ...args: Parameters<WorkspaceMethods[M]>
): Promise<ReturnType<WorkspaceMethods[M]>> {
  return (await post(name, [root, ...args])).json();
}
/**
 * Runs a turn and hands on its events. It goes on when the connection drops, and the host then
 * sends the turn from its start: `again` is called before the first of those events.
 */
export async function run(
  job: Job,
  emit: (event: WireEvent) => void,
  reconnect: boolean,
  again: () => void,
) {
  let restart = () => {};
  while (true) {
    const connection = untilLost();
    try {
      return await stream(
        job,
        (event) => {
          restart();
          restart = () => {};
          emit(event);
        },
        reconnect,
        connection.signal,
      );
    } catch (error) {
      if (!(error instanceof Disconnected)) throw error;
    } finally {
      connection.stop();
    }
    await connected();
    restart = again;
  }
}
async function stream(
  job: Job,
  emit: (event: WireEvent) => void,
  reconnect: boolean,
  signal: AbortSignal,
) {
  // A reload subscribes to an existing turn by sequence. Never submit the prompt twice: a turn
  // the host already has under this id is joined.
  const response = reconnect
    ? await post("follow", { workspace: job.workspace, id: job.id, turnId: job.turnId }, signal)
    : await post("run", job, signal);
  for await (const event of lines<WireEvent>(response)) {
    if (event.type === "end" || event.type === "error") return event;
    emit(event);
  }
  throw Error("Agent connection closed");
}
async function* lines<Line>(response: Response) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read().catch(lost);
    if (done) return;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) yield JSON.parse(line) as Line;
  }
}
/** Reads what happened in a turn and follows it to its end, or until `signal` stops it. */
export async function followTurn(
  turn: { workspace: string; id: string; turnId: string },
  show: (event: WireEvent) => void,
  signal: AbortSignal,
) {
  const response = await request("follow", JSON.stringify(turn), "application/json", signal);
  for await (const event of lines<WireEvent>(response)) show(event);
}
/** Follows what a command prints, until it ends or `signal` stops it. */
export async function followOutput(
  command: { workspace: string; id: string; turnId: string; step: string },
  show: (frame: OutputFrame) => void,
  signal: AbortSignal,
) {
  const response = await request("commandOutput", JSON.stringify(command), "application/json", signal);
  for await (const frame of lines<OutputFrame>(response)) show(frame);
}
