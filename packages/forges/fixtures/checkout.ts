import { issueMethods } from "../../issues";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Branch } from "../../pulls/provider";
import { forges, type ForgeOptions } from "../index";
import type { SignIn } from "../services";
import { fakeNetwork, memoryStore } from "./index";

const roots: string[] = [];
export const removeCheckouts = () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));

type Servers = Parameters<typeof fakeNetwork>[0];

/** A checkout with this origin, and the services signed in to nothing. */
export async function checkout(
  origin: string,
  options: Partial<ForgeOptions> = {},
  servers: Servers = {},
) {
  const root = await mkdtemp(join(tmpdir(), "wcb-forge-"));
  roots.push(root);
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  Bun.spawnSync(["git", "remote", "add", "origin", origin], { cwd: root });
  const { request, sent } = fakeNetwork(servers);
  const { secrets } = memoryStore();
  return {
    root,
    store: forges(new Database(":memory:"), { secrets, request, github: async () => false, ...options }),
    sent,
  };
}

/** A checkout with this origin, signed in to the service that `servers` stands in for. */
export async function connected(origin: string, signIn: SignIn, servers: Servers) {
  const made = await checkout(origin, {}, servers);
  await made.store.accounts.signIn(signIn);
  made.sent.length = 0;
  return made;
}

/** A branch with one commit. `pushed` collects what is pushed. */
export function branch(name: string, pushed: string[] = []): Branch {
  return {
    remoteBranches: async () => ["develop", "main"],
    comparison: async () => ({
      branch: name,
      head: "abc",
      commits: [{ subject: "Trim the query", body: "It kept spaces." }],
      files: 1,
      additions: 2,
      deletions: 1,
    }),
    push: async (_, target = name) => void pushed.push(target),
  };
}

/** The calls the Issues page makes, in a checkout that has no GitHub sign-in to fall back to. */
export const issuePage = ({ root, store }: Awaited<ReturnType<typeof connected>>) =>
  issueMethods({
    async provider(scope) {
      const found = await store.issues(root, scope);
      if (!found) throw Error("This would go to GitHub.");
      return found;
    },
    sources: () => store.sources(),
  });
