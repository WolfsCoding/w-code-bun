import { join } from "node:path";
import type { LocalServer } from "./types";

const local = /^(127\.0\.0\.1|0\.0\.0\.0|\*|\[::1?\]|\[::\]|::1?)$/;
/** Ports that listen on this computer, from the output of `netstat -ano` or `lsof -F n`. */
export function listeningPorts(output: string, windows: boolean) {
  const ports = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    // Windows translates the state column. A listener is told by its empty peer instead.
    const match = windows
      ? /^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s/.exec(line)
      : /^n(\S+):(\d+)$/.exec(line);
    if (match && local.test(match[1]) && Number(match[2]) >= 1024) ports.add(Number(match[2]));
  }
  return [...ports].sort((a, b) => a - b);
}
async function listeners() {
  const windows = process.platform === "win32";
  const command = windows
    ? [join(process.env.SystemRoot || "C:\\Windows", "System32", "netstat.exe"), "-ano", "-p"]
    : ["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fn"];
  const outputs = await Promise.all(
    (windows ? ["TCP", "TCPv6"].map((kind) => [...command, kind]) : [command]).map((cmd) => {
      const child = Bun.spawn(cmd, {
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
        windowsHide: true,
        timeout: 5000,
      });
      return new Response(child.stdout).text();
    }),
  );
  return listeningPorts(outputs.join("\n"), windows);
}
async function probe(port: number): Promise<LocalServer | undefined> {
  const url = `http://localhost:${port}/`;
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: { accept: "text/html" },
      signal: AbortSignal.timeout(1000),
    });
    const html = response.headers.get("content-type")?.includes("text/html");
    const moved = response.status >= 300 && response.status < 400;
    if (!moved && (!html || !response.ok)) {
      await response.body?.cancel();
      return;
    }
    const head = moved ? "" : (await response.text()).slice(0, 20_000);
    const title = /<title[^>]*>([^<]{1,200})/i.exec(head)?.[1].trim();
    return { port, url, title: title || "localhost:" + port };
  } catch {}
}
/** Web servers of this computer that answer with a page. `skip` holds the app's own ports. */
export async function localServers(skip: number[]) {
  const ports = (await listeners()).filter((port) => !skip.includes(port)).slice(0, 200);
  const found: LocalServer[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (next < ports.length) {
        const server = await probe(ports[next++]);
        if (server) found.push(server);
      }
    }),
  );
  return found.sort((a, b) => a.port - b.port);
}
