import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Several agents can independently run "bun --bun tsc --noEmit" in this checkout.
// Wait before loading TypeScript. Each invocation still checks its own inputs and
// gets its own diagnostics. The OS releases SQLite's lock even after a hard stop.
const args = process.argv.slice(2).map((arg) => arg.toLowerCase());
if (args.includes("--noemit") && !args.includes("--watch") && !args.includes("-w")) {
  const cache = join(import.meta.dir, "../node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const lock = new Database(join(cache, "w-code-tsc.sqlite"));
  try {
    lock.run("BEGIN IMMEDIATE");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")) throw error;
    console.error("Waiting for another TypeScript check in this checkout to finish.");
    lock.run("PRAGMA busy_timeout=600000");
    lock.run("BEGIN IMMEDIATE");
  }
  process.on("exit", () => lock.close());
}

// The editor and a UI test load TypeScript 5.9 as a library, which 7 no longer is. 7 only checks,
// and its exports leave out this file, hence the path.
require("../node_modules/typescript-7/lib/tsc.js");
