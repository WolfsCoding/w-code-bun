import type { Job, Methods, WireEvent } from "../../packages/protocol";
import type { TerminalProfile, TerminalRequest } from "../../packages/protocol/terminal";

const token = location.hash.slice(1) || sessionStorage.getItem("session");
if (token) {
  sessionStorage.setItem("session", token);
  history.replaceState(null, "", location.pathname);
}
export function connectTerminal(profile: TerminalProfile, size: () => { cols: number; rows: number }) {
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
    send({ type: "open", token: token ?? "", profile, ...size() });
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
async function post(name: string, data: unknown) {
  const res = await fetch("/api/" + name, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw Error((await res.text()) || "Disconnected from workspace");
  return res;
}
export async function call<M extends keyof Methods>(
  name: M,
  ...args: Parameters<Methods[M]>
): Promise<ReturnType<Methods[M]>> {
  return (await post(name, args)).json();
}
export async function run(job: Job, emit: (event: WireEvent) => void, reconnect = false) {
  // A reload subscribes to an existing turn by sequence. Never submit the prompt twice.
  if (reconnect && job.turnId) {
    let cursor = 0;
    for (;;) {
      const events = await call("turnEvents", job.id, job.turnId, cursor);
      for (const { event, sequence } of events) {
        if (event.type === "end") return;
        if (event.type === "error") throw Error(event.value);
        emit(event);
        cursor = sequence;
      }
      if (events.length < 500) await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  const response = await post("run", job);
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
      if (event.type === "end") return;
      if (event.type === "error") throw Error(event.value);
      emit(event);
    }
  }
}
