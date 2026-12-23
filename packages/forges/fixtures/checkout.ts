import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Branch } from "../../pulls/provider";
import { forges } from "../index";
import type { SignIn } from "../services";
import { fakeNetwork, memoryStore, type Fake } from "./index";

const roots: string[] = [];
export const removeCheckouts = () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));

/** A checkout with this origin, signed in to the service that `servers` stands in for. */
export async function connected(
  origin: string,
  signIn: SignIn,
  servers: Record<string, { authorization: string; answer: Fake }>,
) {
  const root = await mkdtemp(join(tmpdir(), "wcb-forge-"));
  roots.push(root);
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  Bun.spawnSync(["git", "remote", "add", "origin", origin], { cwd: root });
  const { request, sent } = fakeNetwork(servers);
  const store = forges(new Database(":memory:"), { secrets: memoryStore().secrets, request });
  await store.accounts.signIn(signIn);
  sent.length = 0;
  return { root, store, sent };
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
