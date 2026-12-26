import { mkdirSync, rmSync, statSync } from "node:fs";
import { arch, cpus, freemem, release, totalmem, type, version as systemVersion } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { version } from "../../../../package.json";
import { checkedProblem, reportText, type Diagnostics } from "@w-code/diagnostics";
import { eventLog } from "./eventLog";
import { appProcesses, toolVersions } from "./processes";
import { resources, type Machine } from "./resources";

type Options = {
  desktop: boolean;
  /** Whether the installed CLIs may be asked for their versions. */
  tools: boolean;
  reveal?: (path: string) => void;
  /** The folders of the projects, whose disks agents write to. */
  projects: () => string[];
  machine?: Partial<Machine>;
};
const PULSE = 1000;
/** As in T3 Code. */
const STALL = 2000;
export function diagnostics(database: string, options: Options) {
  const folder = join(dirname(database), "logs");
  // The desktop app and the web workbench can share a profile, and each has a database of its own.
  const name = basename(database, extname(database));
  const log = eventLog(join(folder, name + ".jsonl"));
  const saved = join(folder, name + "-report.txt");
  let last: Diagnostics | undefined;
  const watched = resources(() => [dirname(database), ...options.projects()], options.machine);
  // Everything in the app shares this thread. When something holds it up, the log says so.
  let beat = performance.now();
  const pulse = setInterval(() => {
    const late = performance.now() - beat - PULSE;
    beat += PULSE + late;
    if (late >= STALL) log.stall("host", late / 1000);
  }, PULSE);
  pulse.unref();
  return {
    log,
    history: watched.history,
    low: watched.low,
    close() {
      clearInterval(pulse);
      watched.close();
      log.close();
    },
    size: () => log.size() + (statSync(saved, { throwIfNoEntry: false })?.size ?? 0),
    clear() {
      rmSync(saved, { force: true });
      log.clear();
    },
    pageError: (problem: unknown) => log.page(checkedProblem(problem)),
    async read(): Promise<Diagnostics> {
      const [processes, tools] = await Promise.all([
        appProcesses().catch(() => undefined),
        options.tools ? toolVersions() : [],
      ]);
      return (last = {
        time: Date.now(),
        app: version,
        desktop: options.desktop,
        runtime: "Bun " + Bun.version,
        system: `${process.platform === "win32" ? systemVersion() : type()} ${release()} ${arch()}`,
        cores: cpus().length,
        memory: { total: totalmem(), free: freemem() },
        uptime: process.uptime(),
        tools,
        ...(processes && { processes }),
        events: log.list(),
      });
    },
    /** Writes the report the user last saw to a file and shows it. */
    async save() {
      if (!options.reveal) throw Error("Saving a file is only available on desktop");
      if (!last) throw Error("There is no report yet.");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      await Bun.write(saved, reportText(last));
      options.reveal(saved);
      return true;
    },
  };
}
