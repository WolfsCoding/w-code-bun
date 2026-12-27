// After build:web, run with Bun. An optional assets directory lets two builds use the same host.
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const project = await fixture();
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
  const root = await realpath(project.root);
  const git = Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  assert.equal(git.exitCode, 0, git.stderr.toString());
  const dir = "src/apps/web/explorer/";
  const active = dir + "search.ts";
  await Bun.write(join(root, active), Bun.file(join(root, "src/search.ts")));
  await Bun.write(join(root, dir, "Timeline.tsx"), "");
  const folder = dir + "details/";
  let child = folder + "initial.ts";
  await Bun.write(join(root, child), "");
  const restored = ["src/", "src/apps/", "src/apps/web/", dir];
  for (let i = 0; i < 32; i++) {
    const path = "src/apps/web/module" + i + "/";
    restored.push(path);
    for (let j = 0; j < 20; j++) await Bun.write(join(root, path, "item" + j + ".ts"), "");
  }
  {
    using db = new Database(project.database);
    const state = JSON.parse((db.query("SELECT data FROM projects").get() as { data: string }).data);
    Object.assign(state.threads[0], { active, tabs: [active] });
    db.run("UPDATE projects SET data = ?", [JSON.stringify(state)]);
  }
  const host = startHost({ ...project, assets: repoPath(process.argv[2] || "dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    for (const event of ["keydown", "click", "input"])
      window.addEventListener(event, () => performance.mark(event), true);
  });
  const tree = page.locator(".explorer:visible");
  const refreshButton = tree.getByRole("button", { name: "Refresh workspace files" });
  const search = tree.getByRole("searchbox");
  async function menu(name: RegExp) {
    await tree.getByText("Files", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name }).click();
  }
  // Measure from the input event until the expected row is visible in the tree's shadow DOM.
  function elapsed(event: string, path: string, selected = false) {
    return page.evaluate(
      async ({ event, path, selected }) => {
        const start = performance.getEntriesByName(event, "mark").at(-1)!.startTime;
        const selector = '[data-item-path="' + path + '"]' + (selected ? '[aria-selected="true"]' : "");
        while (performance.now() - start < 5000) {
          const container = document.querySelector(".explorer file-tree-container");
          const row = container?.shadowRoot?.querySelector(selector);
          if (row?.checkVisibility({ visibilityProperty: true })) return performance.now() - start;
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
        throw Error("Missing Explorer row " + path);
      },
      { event, path, selected },
    );
  }

  for (const expanded of [[], restored]) {
    const samples = [];
    for (let i = 0; i <= 11; i++) {
      await page.goto("about:blank");
      await page.goto(host.url);
      await page.locator(".we-source").getByText("searchProjects", { exact: true }).first().waitFor();
      await page.evaluate(
        ({ root, expanded }) => localStorage.setItem("wcode.explorer." + root, JSON.stringify(expanded)),
        { root, expanded },
      );
      await page.keyboard.press("Control+Shift+E");
      const open = await elapsed("keydown", active, true);
      await tree
        .locator('[data-item-path="' + folder + '"]')
        .first()
        .click();
      const expand = await elapsed("click", child);
      const next = folder + i + ".ts";
      await rename(join(root, child), join(root, next));
      child = next;
      if (await refreshButton.isVisible()) await refreshButton.click();
      else await menu(/^Refresh$/);
      const refresh = await elapsed("click", child);
      if (!(await search.isVisible())) await menu(/^Filter files/);
      await search.fill("Timeline");
      const filter = await elapsed("input", dir + "Timeline.tsx");
      if (i) samples.push({ open, expand, refresh, filter, total: open + expand + refresh + filter });
    }
    console.log("Median milliseconds after warmup,", expanded.length, "restored folders");
    for (const key of ["open", "expand", "refresh", "filter", "total"] as const) {
      const times = samples.map((sample) => sample[key]).sort((a, b) => a - b);
      console.log(key, times[Math.floor(times.length / 2)].toFixed(1));
    }
  }
});
