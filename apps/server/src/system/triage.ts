// Follows T3 Code's in-app triage. See licenses/t3code.txt.
import { mkdir, rename, rm } from "node:fs/promises";
import { arch, release, type } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { git } from "@w-code/workspace/git";
import { version } from "../../../../package.json";
import playbook from "./triagePlaybook.txt" with { type: "text" };

const REPOSITORY = "https://github.com/WolfsCoding/w-code-bun";

type Options = {
  database: string;
  /** How W Code runs, or that it does not. */
  host: string;
  /** Whether the agent is a thread of the host it looks into. */
  inside: boolean;
  repository?: string;
};
const insideNote = `
You are a thread of the W Code described here. Stopping or restarting it ends this conversation. When a
fix needs that, give the user the exact steps and let them do it.
`;

/** Gets the source in the background. Its folder appears once it is complete. */
async function fetchSource(folder: string, repository: string) {
  const part = join(folder, "source.part");
  // Nobody asked for a sign-in, so Git must not open one.
  const quiet = ["-c", "credential.interactive=false", "-c", "core.longpaths=true"];
  try {
    await git(folder, ["clone", "--quiet", "--depth", "1", ...quiet, "--", repository, part]);
    await rename(part, join(folder, "source"));
  } catch {
    await rm(part, { recursive: true, force: true }).catch(() => {});
  }
}

/** Writes what an agent needs to look into a problem with W Code, and returns the file it starts with. */
export async function prepareTriage({ database, host, inside, repository = REPOSITORY }: Options) {
  const now = new Date();
  const profile = dirname(database);
  const log = join(profile, "logs", basename(database, extname(database)) + ".jsonl");
  const folder = join(profile, "triage", now.toISOString().replace(/[:.]/g, "-"));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "prompt.md");
  await Bun.write(
    file,
    `A W Code user has a problem with it and started this session. Follow the playbook below. If the user
did not say yet what went wrong, start by asking.

# This computer

Written ${now.toISOString()}.

- W Code: ${version}
- Host: ${host}
- System: ${type()} ${release()} ${arch()}
- Runtime: Bun ${Bun.version}
- Repository: ${REPOSITORY}
${inside ? insideNote : ""}
## Paths

- Profile: ${profile}
- Database (SQLite, in use while W Code runs): ${database}
- The app's log: ${log}, and the one before it with .old at its end
- The host's log, without a window: ${join(profile, "host.log")}
- Source: ${join(folder, "source")}
  W Code is cloning it. The folder appears once it is complete. If it is not there after a few minutes,
  clone the repository there yourself.
- Private, NEVER read: ${["secrets", "accounts", "webview", "browser", "relay.key"].map((name) => join(profile, name)).join(", ")}

---

${playbook}`,
  );
  return { file, folder, source: fetchSource(folder, repository) };
}
