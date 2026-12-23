import type { startCli } from "./process";

export type Json = Record<string, unknown>;
type Frame = { id?: number | string; method?: string; params?: Json; result?: Json; error?: Json };

/** Speaks JSON-RPC with `codex app-server` over an open process. */
export function connect(
  cli: ReturnType<typeof startCli>,
  handlers: {
    notify: (method: string, params: Json) => void;
    /** The answer to a request of the server. Undefined refuses it as unknown. */
    request: (method: string, params: Json) => Promise<Json | undefined>;
  },
) {
  const waiting = new Map<
    number | string,
    { resolve: (result: Json) => void; reject: (error: Error) => void }
  >();
  let last = 0;
  let open = true;
  const send = (frame: Frame) => void cli.write(JSON.stringify(frame) + "\n");
  const closed = cli
    .read((raw) => {
      const { id, method, params = {}, result, error } = raw as Frame;
      if (method === undefined) {
        const call = id === undefined ? undefined : waiting.get(id);
        if (id !== undefined) waiting.delete(id);
        if (error) call?.reject(Error(String(error.message ?? "Codex refused a request.")));
        else call?.resolve(result ?? {});
      } else if (id === undefined) handlers.notify(method, params);
      else
        void handlers.request(method, params).then(
          (answer) =>
            send(
              answer
                ? { id, result: answer }
                : { id, error: { code: -32601, message: "Not supported by W Code Bun" } },
            ),
          (failure) => send({ id, error: { code: -32603, message: String(failure) } }),
        );
    })
    .finally(() => (open = false));
  return {
    /** Settles once the server is gone. A call it left open stays open, so watch this too. */
    closed,
    call: (method: string, params: Json) =>
      new Promise<Json>((resolve, reject) => {
        if (!open) return reject(Error("Codex closed the connection."));
        const id = ++last;
        waiting.set(id, { resolve, reject });
        send({ id, method, params });
      }),
    async open() {
      await this.call("initialize", {
        clientInfo: { name: "w-code-bun", title: "W Code Bun", version: "0" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      send({ method: "initialized" });
    },
  };
}
