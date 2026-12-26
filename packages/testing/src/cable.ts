import type { Socket } from "bun";

type Peer = { other?: Socket<Peer>; waiting: Buffer[]; dead?: boolean };

/**
 * A connection to the host that can be cut. The page opens `url`, and the port in what it sends is
 * replaced with the host's, which only answers to its own address.
 */
export function cable(hostUrl: string) {
  const target = new URL(hostUrl);
  const open = new Set<Socket<Peer>>();
  let cut = false;
  const swap = (data: Buffer, from: number, to: number) =>
    Buffer.from(data.toString("latin1").replaceAll(`127.0.0.1:${from}`, `127.0.0.1:${to}`), "latin1");
  // Bun's sockets take what fits, and the rest waits for `drain`.
  function send(socket: Socket<Peer>, data: Buffer) {
    const { waiting, dead } = socket.data;
    if (dead) return;
    if (waiting.length) return void waiting.push(data);
    const sent = socket.write(data);
    if (sent < data.length) waiting.push(data.subarray(sent));
  }
  function drain(socket: Socket<Peer>) {
    const { waiting } = socket.data;
    while (waiting.length) {
      const sent = socket.write(waiting[0]);
      if (sent < waiting[0].length) return void (waiting[0] = waiting[0].subarray(sent));
      waiting.shift();
    }
  }
  const close = (socket: Socket<Peer>) => {
    open.delete(socket);
    socket.data.other?.end();
  };
  const server = Bun.listen<Peer>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      async open(socket) {
        socket.data = { waiting: [] };
        if (cut) return socket.terminate();
        open.add(socket);
        const early: Buffer[] = [];
        socket.data.other = { write: (data: Buffer) => early.push(data) } as never;
        const other = await Bun.connect<Peer>({
          hostname: "127.0.0.1",
          port: Number(target.port),
          data: { other: socket, waiting: [] },
          socket: {
            data: (_, data) => send(socket, swap(data, Number(target.port), server.port)),
            drain,
            close,
          },
        });
        socket.data.other = other;
        for (const data of early) send(other, data);
      },
      data(socket, data) {
        const { other } = socket.data;
        const next = swap(data, server.port, Number(target.port));
        if (other?.data) send(other, next);
        else other?.write(next);
      },
      drain,
      close,
    },
  });
  // A port of another length would change the length of what is sent.
  if (String(server.port).length !== target.port.length) throw Error("Run it again for another port.");
  return {
    url: hostUrl.replace(":" + target.port, ":" + server.port),
    cut() {
      cut = true;
      for (const socket of open) {
        socket.data.other?.terminate?.();
        socket.terminate();
      }
      open.clear();
    },
    /** What is open looks open and carries nothing more, as after a change of network. */
    silence() {
      for (const socket of open)
        for (const end of [socket, socket.data.other]) if (end?.data) end.data.dead = true;
    },
    join() {
      cut = false;
    },
    stop: () => server.stop(true),
  };
}
