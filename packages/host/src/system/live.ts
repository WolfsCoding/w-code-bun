import type { ServerWebSocket, WebSocketHandler } from "bun";
import type { SocketData } from "@w-code/remote/gateway";
import type { stateSync } from "../threads/sync";

type Data = SocketData & { unlisten?: () => void };

/** Tells a page that others changed something. The page then asks what. Every other socket is a terminal. */
export function liveSockets(
  sync: ReturnType<typeof stateSync> | undefined,
  terminal: WebSocketHandler<Data>,
): WebSocketHandler<Data> {
  const isPage = (ws: ServerWebSocket<Data>) => ws.data.page !== undefined;
  return {
    ...terminal,
    open(ws) {
      if (!isPage(ws)) return terminal.open?.(ws);
      try {
        ws.data.unlisten = sync!.listen(ws.data.page!, () => ws.send("changed"));
      } catch {
        // The host restarted, or the page was away too long.
        ws.close(4002, "Reload");
      }
    },
    message(ws, message) {
      if (!isPage(ws)) return terminal.message?.(ws, message);
    },
    close(ws, code, reason) {
      if (!isPage(ws)) return terminal.close?.(ws, code, reason);
      ws.data.unlisten?.();
    },
  };
}
