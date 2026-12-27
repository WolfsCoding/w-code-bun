import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgeAccounts } from "./accounts";
import { fakeNetwork, memoryStore } from "./fixtures";
import { publish } from "./publish";

test("publishing uses the chosen host and visibility and pushes only the checked out branch", async () => {
  const folder = await mkdtemp(join(tmpdir(), "wcb-forge-"));
  const db = new Database(":memory:");
  const { secrets } = memoryStore();
  const address = "https://git.example.invalid";
  const { request, sent } = fakeNetwork({
    [address]: {
      authorization: "Bearer test",
      async answer(req, url) {
        if (url.pathname === "/api/v4/user") return { username: "sam" };
        if (url.pathname === "/api/v4/projects" && req.method === "POST") {
          expect(await req.json()).toEqual({ name: "work", path: "work", visibility: "private" });
          return { id: 1 };
        }
      },
    },
  });
  const accounts = forgeAccounts(db, secrets, request);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/.test(key)));
  function git(...args: string[]) {
    const result = Bun.spawnSync(
      ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: folder, env },
    );
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }
  try {
    const [account] = await accounts.signIn({ service: "gitlab", address, token: "test" });
    git("init", "--bare", "-b", "main", "target.git");
    git("init", "-b", "main", "checkout");
    const root = join(folder, "checkout");
    const local = join(folder, "target.git").replaceAll("\\", "/");
    const clone = address + "/sam/work.git";
    git("-C", root, "config", "url." + local + ".pushInsteadOf", clone);
    git("-C", root, "commit", "--allow-empty", "--no-gpg-sign", "-m", "Start");
    git("-C", root, "branch", "unpublished");
    await expect(publish(root, "sam/../work", "private", account.id, accounts)).rejects.toThrow(
      "owner/name",
    );
    expect(await publish(root, "sam/work", "private", account.id, accounts)).toBe("sam/work");
    expect(git("-C", root, "config", "remote.origin.url")).toBe(clone);
    expect(git("-C", local, "branch", "--format=%(refname:short)")).toBe("main");
    expect(sent.map((item) => item.path)).toEqual(["/api/v4/user", "/api/v4/projects"]);
  } finally {
    db.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}, 30000);
