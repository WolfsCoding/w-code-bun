import type { Job, Methods, WireEvent } from "../../packages/protocol";

const token = location.hash.slice(1) || sessionStorage.getItem("session");
if (token) {
  sessionStorage.setItem("session", token);
  history.replaceState(null, "", location.pathname);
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
export async function run(job: Job, emit: (event: WireEvent) => void) {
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
