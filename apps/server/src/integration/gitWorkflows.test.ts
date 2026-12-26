import { expect, test } from "bun:test";
import type { GitScope, WorkspaceMethods } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { hunkId, textHunks } from "@w-code/workspace/git-hunks";
import { realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startHost } from "..";

test("the host stages reviewed hunks and refuses stale staging and checkpoint restores", async () => {
  const project = await fixture();
  const root = await realpath(project.root);
  const path = "src/search.ts";
  const file = join(root, path);
  const before = await Bun.file(file).text();
  const after = before
    .replace("limit = 10", "limit = 20")
    .replace("tag.toLowerCase", "tag.trim().toLowerCase");
  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
        GIT_CONFIG_GLOBAL: join(project.profile, "no-config"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString();
  }
  let host: ReturnType<typeof startHost> | undefined;
  try {
    git("init", "-b", "main");
    git("config", "core.autocrlf", "false");
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "base");
    host = startHost({
      root,
      database: project.database,
      assets: resolve(import.meta.dir, "../../../../examples/frontend"),
      async run() {
        await Bun.write(file, after);
      },
    });
    const { origin, url } = host;
    async function post(method: string, args: unknown) {
      const response = await fetch(origin + "/api/" + method, {
        method: "POST",
        headers: { origin, authorization: "Bearer " + new URL(url).hash.slice(1) },
        body: JSON.stringify(args),
      });
      if (!response.ok) throw Error(await response.text());
      return response;
    }
    async function call<K extends keyof WorkspaceMethods>(
      method: K,
      ...args: Parameters<WorkspaceMethods[K]>
    ): Promise<ReturnType<WorkspaceMethods[K]>> {
      return (await post(method, [root, ...args])).json();
    }
    async function selection(scope: GitScope) {
      const { revision, [scope]: entries } = (await call("git")).checkout!;
      const entry = entries.find((item) => item.path === path)!;
      const { header, hunks } = textHunks(entry, await call("diff", path, scope))!;
      return Promise.all(
        hunks.map(async (part, hunk) => ({
          path,
          revision,
          hunk,
          hunkId: await hunkId(scope, header, part),
        })),
      );
    }
    const turn = {
      id: "thread",
      turnId: "turn",
      workspace: root,
      access: "full-access",
      provider: "codex",
      prompt: "edit",
      userText: "edit",
    };
    await (await post("run", turn)).text();
    const key = [turn.id, turn.turnId] as const;
    expect(await call("turnChanges", ...key)).toMatchObject([{ path, before, after }]);
    const hunks = await selection("unstaged");
    expect(hunks).toHaveLength(2);
    await call("gitAction", { kind: "stageHunk", ...hunks[0] });
    expect(git("show", ":" + path)).toBe(before.replace("limit = 10", "limit = 20"));
    await call("gitAction", { kind: "unstageHunk", ...(await selection("staged"))[0] });
    expect(git("show", ":" + path)).toBe(before);
    async function lines(scope: GitScope) {
      const current = await selection(scope);
      return {
        path,
        revision: current[0].revision,
        hunks: current.map(({ hunk, hunkId }) => ({ hunk, hunkId, lines: [0, 1] })),
      };
    }
    await call("gitAction", { kind: "stageLines", ...(await lines("unstaged")) });
    expect(git("show", ":" + path)).toBe(after);
    await call("gitAction", { kind: "unstageLines", ...(await lines("staged")) });
    expect(git("show", ":" + path)).toBe(before);
    const action = { kind: "stageLines" as const, ...(await lines("unstaged")) };
    const expected = await call("previewCheckpoint", ...key, null, "before");
    expect(expected).toEqual([path]);
    await Bun.write(file, after + "// external edit\n");
    await expect(call("gitAction", action)).rejects.toThrow("Git status changed");
    await expect(call("restoreCheckpoint", ...key, null, "before", expected)).rejects.toThrow(
      "Conflict",
    );
    expect(await Bun.file(file).text()).toBe(after + "// external edit\n");
    expect(git("show", ":" + path)).toBe(before);
  } finally {
    await host?.close();
    await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
  }
}, 15000);
