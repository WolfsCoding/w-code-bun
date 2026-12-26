import type { ServerWebSocket, WebSocketHandler } from "bun";
import type { SocketData } from "@w-code/remote/gateway";
import { alive } from "@w-code/contracts/calls";
import { syncResult } from "../threads/persistence";
import type { StateSync } from "../threads/sync";
import { pageCalls } from "./calls";

type Caller = NonNullable<SocketData["caller"]>;
type Data = SocketData & { unlisten?: () => void; calls?: ReturnType<typeof pageCalls> };

/**
 * Tells a page that others changed something, which then asks what, and answers the calls of a
 * page. Every other socket is a terminal.
 */
export function liveSockets(
  sync: StateSync["Service"] | undefined,
  answer: (method: string, args: unknown, caller: Caller) => Promise<Response>,
  terminal: WebSocketHandler<Data>,
): WebSocketHandler<Data> {
  const isPage = (ws: ServerWebSocket<Data>) => ws.data.page !== undefined;
  return {
    ...terminal,
    open(ws) {
      const { caller } = ws.data;
      if (caller) {
        ws.data.calls = pageCalls(ws, (method, args) => answer(method, args, caller));
        return;
      }
      if (!isPage(ws)) return terminal.open?.(ws);
      try {
        ws.data.unlisten = syncResult(sync!.listen(ws.data.page!, () => ws.send("changed")));
      } catch {
        // The host restarted, or the page was away too long.
        ws.close(4002, "Reload");
      }
    },
    message(ws, message) {
      if (ws.data.calls) return ws.data.calls.message(String(message));
      if (!isPage(ws)) return terminal.message?.(ws, message);
      // The page asks whether this end is still there.
      ws.send(alive);
    },
    drain(ws) {
      if (ws.data.calls) return ws.data.calls.drain();
      return terminal.drain?.(ws);
    },
    close(ws, code, reason) {
      if (ws.data.calls) return ws.data.calls.close();
      if (!isPage(ws)) return terminal.close?.(ws, code, reason);
      ws.data.unlisten?.();
    },
  };
}
