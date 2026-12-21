import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { output, port, readBoard, serialize } from "./model";

mkdirSync(output, { recursive: true });
const pidFile = join(output, "watcher.pid");
const stopFile = join(output, "stop");
function owner() {
  if (!existsSync(pidFile)) return 0;
  const pid = Number(readFileSync(pidFile, "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error("Invalid watcher.pid");
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      if (readFileSync(pidFile, "utf8") === String(pid)) unlinkSync(pidFile);
      return 0;
    }
    throw error;
  }
}

const command = process.argv[2] || "start";
function template(labels?: Record<string, string>, milestone?: string) {
  const source = (name: string) => readFileSync(join(import.meta.dir, name), "utf8");
  return source("dashboard.html")
    .replace("/* styles */", () => source("dashboard.css"))
    .replace(
      "/* client */",
      () =>
        (labels ? "window.galleryLabels = " + serialize(labels) + ";\n" : "") +
        (milestone ? "window.galleryCorrection = " + serialize(milestone) + ";\n" : "") +
        source("client.js"),
    );
}
// Refresh the local HTML without replacing the process that owns data.js.
if (command === "refresh") {
  const row = readBoard().rows.find((r) => r.key === "manager");
  if (!row?.screenshots.length) throw Error("No gallery to refresh");
  publish(
    "index.html",
    template(Object.fromEntries(row.screenshots.map((url, i) => [url, row.captions[i]])), row.milestone),
  );
  process.exit(0);
}
const pid = owner();
if (command === "stop") {
  if (pid) {
    writeFileSync(stopFile, String(pid));
    for (let i = 0; i < 50 && existsSync(pidFile); i++) await Bun.sleep(100);
    if (existsSync(pidFile)) throw Error("Watcher did not acknowledge the stop request.");
  }
  console.log("Dashboard watcher stopped.");
  process.exit(0);
}
if (command === "status" || pid) {
  console.log(pid ? `Dashboard watcher running (PID ${pid}).` : "Dashboard watcher stopped.");
  process.exit(0);
}
if (command !== "start")
  throw Error("Usage: bun tools/port-dashboard/watch.ts [start|status|stop|refresh]");
writeFileSync(pidFile, String(process.pid), { flag: "wx" });
process.on("exit", () => {
  if (existsSync(pidFile) && readFileSync(pidFile, "utf8") === String(process.pid)) unlinkSync(pidFile);
});
for (const event of ["SIGINT", "SIGTERM"] as const) process.on(event, () => process.exit(0));

function publish(file: string, value: string) {
  const path = join(output, file);
  writeFileSync(path + ".tmp", value);
  renameSync(path + ".tmp", path);
}

let last = "";
let heartbeat = 0;
function refresh() {
  try {
    const data = serialize(readBoard());
    const now = Date.now();
    if (data === last && now - heartbeat < 15_000) return;
    publish("data.js", `window.portDashboard(${data}, ${now});\n`);
    last = data;
    heartbeat = now;
  } catch (error) {
    console.error(new Date(), error);
  }
}
refresh();
if (!last) throw Error("Unable to publish dashboard data.");
publish("index.html", template());
console.log(`Watching ${port} (PID ${process.pid}). Open ${join(output, "index.html")}.`);

let timer: ReturnType<typeof setTimeout>;
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 180);
}
for (const folder of [port, join(port, "reports")]) {
  if (!existsSync(folder)) continue;
  watch(folder, (_, file) => {
    if (!file || file.endsWith(".json")) schedule();
  }).on("error", (error) => console.error("Using periodic refresh", error));
}
// Recover from dropped filesystem events, including replacement of the reports folder.
setInterval(refresh, 5000);
setInterval(() => {
  if (existsSync(stopFile) && readFileSync(stopFile, "utf8") === String(process.pid)) {
    unlinkSync(stopFile);
    process.exit(0);
  }
}, 500);
