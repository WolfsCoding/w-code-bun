import { realpathSync } from "node:fs";
import { startHost, type HostOptions } from "./index";

// One origin, bearer capability, job registry and state key per verified checkout.
export function startWebWorkbench(
  options: Pick<HostOptions, "assets" | "root" | "database" | "run" | "connect" | "terminal">,
) {
  const hosts = new Map<string, ReturnType<typeof startHost>>();
  let closed = false;
  function open(root: string) {
    if (closed) throw Error("Workbench closed.");
    let host = hosts.get(root);
    if (!host) {
      host = startHost({ ...options, root, openWorktree: open });
      hosts.set(root, host);
    }
    return { url: host.url };
  }
  return {
    ...open(realpathSync(options.root)),
    async close() {
      closed = true;
      const stopping = Array.from(hosts.values(), (host) => host.close());
      hosts.clear();
      await Promise.all(stopping);
    },
  };
}
