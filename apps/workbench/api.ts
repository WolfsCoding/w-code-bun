import type { Job, Methods, WireEvent, WorkspaceMethods } from "../../packages/protocol";
import type { TerminalRequest, TerminalSize } from "../../packages/protocol/terminal";
import { serveProjectFiles } from "../../packages/editor/language/services";

const token = location.hash.slice(1) || sessionStorage.getItem("session");
if (token) {
  sessionStorage.setItem("session", token);
  history.replaceState(null, "", location.pathname);
}
// The editor's language services read a workspace's files in a worker, with this session's access.
serveProjectFiles({
  url: location.origin + "/api/sourceFiles",
  headers: { authorization: "Bearer " + token },
});
type FirstFrame<T extends TerminalRequest["type"]> = Omit<
  Extract<TerminalRequest, { type: T }>,
  "token" | keyof TerminalSize
>;
/** Opens a shell, or attaches to one the host still runs. It outlives the socket until `end`. */
export function connectTerminal(
  first: FirstFrame<"open"> | FirstFrame<"attach">,
  size: () => TerminalSize,
) {
  const socket = new WebSocket("/api/terminal");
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
async function post(name: string, data: unknown) {
  const res = await fetch("/api/" + name, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw Error((await res.text()) || "Disconnected from workspace");
  return res;
}
export async function call<M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
  name: M,
  ...args: Parameters<Methods[M]>
): Promise<ReturnType<Methods[M]>> {
  return (await post(name, args)).json();
}
/** Calls a method in the workspace with this root. Components reach it through `Workspace.call`. */
export async function callIn<M extends keyof WorkspaceMethods>(
  root: string,
  name: M,
  ...args: Parameters<WorkspaceMethods[M]>
): Promise<ReturnType<WorkspaceMethods[M]>> {
  return (await post(name, [root, ...args])).json();
}
export async function run(job: Job, emit: (event: WireEvent) => void, reconnect = false) {
  // A reload subscribes to an existing turn by sequence. Never submit the prompt twice.
  const response = reconnect
    ? await post("follow", { workspace: job.workspace, id: job.id, turnId: job.turnId })
    : await post("run", job);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) throw Error("Agent connection closed");
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line) as WireEvent;
      if (event.type === "end" || event.type === "error") return event;
      emit(event);
    }
  }
}
