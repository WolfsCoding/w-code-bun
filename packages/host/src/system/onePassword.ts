// The syntax and the call follow T3 Code's secret-provider-onepassword. See licenses/t3code.txt.
import { commandFor, stopProcess } from "@w-code/agents/process";

const name = String.raw`[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]*[A-Za-z0-9._-])?`;
/** A header can have its scheme in front. */
const reference = new RegExp(
  String.raw`^((?:[A-Za-z]+ )?)(op://${name}(?:/${name}){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?)$`,
);
// Long enough to unlock 1Password by hand.
const PATIENCE = 45_000;

/** Reads the values the user keeps in 1Password through its CLI, `op`. */
export function onePassword(account: () => string, command = ["op"]) {
  const [binary, ...prefix] = command;
  // Kept in memory, because each read can ask the user to unlock 1Password.
  const kept = new Map<string, Promise<string>>();
  async function read(path: string, from: string) {
    const program = Bun.which(binary);
    if (!program) throw Error("Install the 1Password CLI, op, to use a 1Password reference.");
    // The CLI's own cache is a background process that cannot ask to unlock.
    const args = ["--cache=false", "read", ...(from ? ["--account=" + from] : []), "--no-newline", path];
    const child = Bun.spawn(commandFor(program, [...prefix, ...args]), {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stopProcess(child);
    }, PATIENCE);
    const [value, log, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]).finally(() => clearTimeout(timer));
    if (late) throw Error("1Password did not answer. Unlock it and try again.");
    if (code !== 0) {
      const reason = log.trim().replace(/^\[ERROR\] [\d/]+ [\d:]+ /, "");
      throw Error(`1Password could not read ${path}. ${reason.slice(0, 300)}`.trim());
    }
    if (!value.trim()) throw Error(`${path} is empty in 1Password.`);
    return value;
  }
  const isReference = (value: string) => /^(?:[a-z]+ )?op:\/\//i.test(value.trim());
  return {
    isReference,
    /** The value a reference stands for, and any other as it is. `again` reads it even when it is known, as for a one-time code. */
    async reveal(value: string, again = false) {
      if (!isReference(value)) return value;
      const [, scheme, path] = (value.length <= 1024 && reference.exec(value.trim())) || [];
      if (!path)
        throw Error(
          "Use a 1Password reference like op://vault/item/field. For a name with special characters, use its ID.",
        );
      const from = account();
      const key = from + "\n" + path;
      const known = again ? undefined : kept.get(key);
      const reading = known ?? read(path, from);
      kept.set(key, reading);
      // A read that failed is tried again next time.
      reading.catch(() => kept.get(key) === reading && kept.delete(key));
      return scheme + (await reading);
    },
    forget: () => kept.clear(),
  };
}
export type OnePassword = ReturnType<typeof onePassword>;
