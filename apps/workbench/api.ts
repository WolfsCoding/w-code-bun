import type { Job, Methods, WireEvent, WorkspaceMethods } from "../../packages/protocol";
import type { TerminalProfile, TerminalRequest } from "../../packages/protocol/terminal";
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
export function connectTerminal(
  profile: TerminalProfile,
  cwd: string,
  size: () => { cols: number; rows: number },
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
    send({ type: "open", token: token ?? "", profile, cwd, ...size() });
    if (pending) input(pending);
    pending = "";
  };
  return {
    socket,
    input,
    resize() {
      if (socket.readyState === WebSocket.OPEN) send({ type: "resize", ...size() });
    },
  };
}
const post = (name: string, data: unknown) => request(name, JSON.stringify(data), "application/json");
async function request(name: string, body: BodyInit, type: string) {
  const res = await fetch("/api/" + name, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "Content-Type": type },
    body,
  });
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
