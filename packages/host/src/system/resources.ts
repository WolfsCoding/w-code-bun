import { readFile, statfs } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { parse } from "node:path";
import type { LowResources, ResourceSample } from "@w-code/diagnostics";
import { look } from "./processes";

const GB = 1024 ** 3;
const HOUR = 60 * 60000;
type Space = { free: number; total: number };

export type Machine = {
  /** Undefined where the system does not tell what programs could still get. */
  memory: () => Promise<Space | undefined>;
  disk: (folder: string) => Promise<Space>;
  /** Milliseconds between two samples. */
  every: number;
};
const thisMachine: Machine = {
  async memory() {
    const total = totalmem();
    if (process.platform === "win32") return { free: freemem(), total };
    // Elsewhere "free" leaves out the caches that programs can have.
    if (process.platform !== "linux") return;
    const available = /^MemAvailable:\s+(\d+) kB/m.exec(await readFile("/proc/meminfo", "utf8"))?.[1];
    return available ? { free: Number(available) * 1024, total } : undefined;
  },
  async disk(folder) {
    const { bavail, blocks, bsize } = await statfs(folder);
    return { free: bavail * bsize, total: blocks * bsize };
  },
  every: 15000,
};

/** Below the limit it is low, and it stays so until a quarter more is free, so it does not flicker. */
const isLow = ({ free }: Space, limit: number, before: boolean) =>
  free < (before ? limit * 1.25 : limit);
const memoryLimit = ({ total }: Space) => Math.min(GB, total * 0.05);
const diskLimit = ({ total }: Space) => Math.min(5 * GB, total * 0.05);
// A folder on another machine can take long to answer, or start that machine.
const isLocal = (folder: string) => !/^[\\/]{2}/.test(folder);

/** Watches what the app uses and what the computer has left. Nothing of it is stored. */
export function resources(folders: () => string[], replaced: Partial<Machine> = {}) {
  const machine = { ...thisMachine, ...replaced };
  const samples: ResourceSample[] = [];
  let low: LowResources = {};
  let last: Awaited<ReturnType<typeof look>> | undefined;
  let running = false;

  async function sampleUse() {
    const next = await look(last);
    const sum = (part: "cpu" | "memory") => next.tree.reduce((all, item) => all + item[part], 0);
    const time = Date.now();
    // The first look has no use to compare with.
    if (last) samples.push({ time, cpu: sum("cpu"), memory: sum("memory") });
    last = next;
    while (samples.length && samples[0].time < time - HOUR) samples.shift();
  }
  async function readMemory(): Promise<LowResources["memory"]> {
    const memory = await machine.memory();
    if (memory && isLow(memory, memoryLimit(memory), !!low.memory))
      return { since: low.memory?.since ?? Date.now(), free: memory.free };
  }
  async function readDisk(): Promise<LowResources["disk"]> {
    const disks = await Promise.all(
      folders()
        .filter(isLocal)
        .map(async (folder) => {
          const space = await machine.disk(folder).catch(() => undefined);
          const drive = /^[a-z]:/i.exec(parse(folder).root)?.[0].toUpperCase();
          return space && { ...space, drive };
        }),
    );
    const [worst] = disks
      .filter((disk) => disk !== undefined)
      .filter((disk) => isLow(disk, diskLimit(disk), !!low.disk && low.disk.drive === disk.drive))
      .sort((a, b) => a.free - b.free);
    if (!worst) return;
    const { free, drive } = worst;
    const since = low.disk?.drive === drive ? low.disk?.since : undefined;
    return { since: since ?? Date.now(), free, ...(drive && { drive }) };
  }
  async function sample() {
    if (running) return;
    running = true;
    const [, memory, disk] = await Promise.all([
      sampleUse().catch(() => {}),
      readMemory().catch(() => undefined),
      readDisk().catch(() => undefined),
    ]);
    low = { ...(memory && { memory }), ...(disk && { disk }) };
    running = false;
  }
  void sample();
  const timer = setInterval(() => void sample(), machine.every);
  timer.unref();
  return {
    history: () => samples,
    low: () => low,
    close: () => clearInterval(timer),
  };
}
