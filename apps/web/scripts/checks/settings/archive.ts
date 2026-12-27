// Run after build:web. Exercise the real settings dialog and its saved thread state.
import { strict as assert } from "node:assert";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { mkdir, realpath, rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { State } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { callOverRequests, choose } from "@w-code/testing/ui";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const project = await fixture();
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
  const second = join(project.profile, "comet");
  await mkdir(second);
  const now = Date.now();
  {
    using db = new Database(project.database);
    const row = db.query<{ data: string }, []>("SELECT data FROM projects").get()!;
    const state: State = JSON.parse(row.data);
    const archived = {
      ...state.threads[1],
      settled: true,
      archivedAt: now - 600000,
      createdAt: now - 86400000,
    };
    state.threads[1] = archived;
    state.threads[2] = {
      ...archived,
      id: "second",
      title: "Refactor café filters",
      archivedAt: now - 60000,
    };
    db.run("UPDATE projects SET data=?", [JSON.stringify(state)]);
    const threads = Array.from({ length: 300 }, (_, i) => ({
      ...archived,
      id: "comet-" + i,
      title: "Milestone " + i,
      archivedAt: now - 60000 - i,
    }));
    db.run("INSERT INTO projects VALUES (?,?)", [
      await realpath(second),
      JSON.stringify({ ...state, threads, current: null }),
    ]);
  }
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: async () => {},
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
  });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    locale: "en-US",
    colorScheme: "dark",
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const search = dialog.getByRole("searchbox", { name: "Search archived threads" });
  const scope = dialog.getByLabel("Project scope", { exact: true });
  async function open() {
    await page.locator(".threadbar").waitFor();
    await page.keyboard.press("Control+,");
    await button("Archive").click();
  }
  async function shot(name: string) {
    if (process.env.ARCHIVE_SHOTS)
      await dialog.screenshot({ path: join(process.env.ARCHIVE_SHOTS, name + ".png") });
  }
  await callOverRequests(page);
  await page.goto(host.url);
  await open();
  await search.waitFor();
  assert.equal(await dialog.locator(".archive-list").count(), 2);
  assert((await dialog.locator(".archive-list .pref-row").count()) < 100);
  await shot("full");
  await dialog.locator(".pref-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await button("Delete Milestone 299").waitFor();
  await dialog.locator(".pref-scroll").evaluate((el) => (el.scrollTop = 0));
  await search.fill("cafe");
  await button("Unarchive Refactor café filters").waitFor();
  assert.equal(await dialog.locator(".archive-list").count(), 1);
  await search.fill("keybaord");
  await button("Delete Add keyboard shortcuts").waitFor();
  await search.fill("missingthread");
  await dialog.getByText("No matching archived threads").waitFor();
  await shot("no-match");
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await search.fill("orbit");
  assert.equal(await dialog.locator(".archive-list").count(), 1);
  await button("Clear search").click();
  assert(await search.evaluate((el) => document.activeElement === el));
  await choose(scope, await realpath(project.root));
  await dialog.getByText("Archived 10m ago · Created 1d ago").waitFor();
  await shot("scoped");
  await dialog.getByText("Refactor café filters").click({ button: "right" });
  await dialog.getByRole("menuitem", { name: "Unarchive" }).click();
  await button("Unarchive Refactor café filters").waitFor({ state: "detached" });
  await button("Delete Add keyboard shortcuts").click();
  const confirm = page.getByRole("alertdialog", { name: "Delete thread?" });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await dialog.getByText("Add keyboard shortcuts", { exact: true }).click({ button: "right" });
  await dialog.getByRole("menuitem", { name: "Delete" }).click();
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/persist") && !r.request().postData()?.includes("Add keyboard shortcuts"),
    ),
    confirm.getByRole("button", { name: "Delete", exact: true }).click(),
  ]);
  await dialog.getByText("No archived threads").waitFor();
  await dialog.getByText("Archive a thread").waitFor();
  await shot("empty");
  await page.reload();
  await open();
  await choose(scope, await realpath(project.root));
  await dialog.getByText("No archived threads").waitFor();
  await button("Close").click();
  await page.locator(".threadbar").getByText("Refactor café filters", { exact: true }).waitFor();
  // Two environments may even have the same project and thread ids.
  await page.route("**/api/machines", (route) =>
    route.fulfill({
      json: {
        machines: [{ id: "lab", label: "Studio", link: "read" }],
        distros: [],
        forwards: [],
      },
    }),
  );
  const root = await realpath(second);
  await page.route("**/api/archiveIndex", (route) =>
    route.fulfill({
      json: {
        writable: true,
        projects: [{ id: root, root, name: "Laboratory" }],
        threads: [
          {
            id: "comet-0",
            project: root,
            title: "Linked thread",
            archivedAt: now,
            createdAt: now,
            updated: now,
          },
        ],
      },
    }),
  );
  await open();
  const environment = dialog.getByLabel("Environment scope", { exact: true });
  await environment.waitFor();
  await search.fill("studio");
  await button("Unarchive Linked thread").waitFor();
  assert(await button("Delete Linked thread").isDisabled());
  await search.press("Escape");
  await choose(environment, "lab");
  assert.equal(await dialog.locator(".archive-list").count(), 1);
  await button("Unarchive Linked thread").waitFor();
  await choose(environment, "");
  await button("Unarchive Milestone 0").waitFor();
  assert.equal(await button("Unarchive Linked thread").count(), 0);
  await button("Close").click();
  await page.route("**/api/machines", (route) =>
    route.fulfill({
      json: {
        machines: [{ id: "lab", label: "Studio", link: "full" }],
        distros: [],
        forwards: [],
      },
    }),
  );
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/editArchivedThread", async (route) => {
    await pending.promise;
    await route.fulfill({ status: 400, body: "The thread is no longer archived." });
  });
  await open();
  await choose(environment, "lab");
  await button("Unarchive Linked thread").click();
  assert(await button("Delete Linked thread").isDisabled());
  pending.resolve();
  await dialog.getByText(/Failed to unarchive thread/).waitFor();
  assert(await button("Delete Linked thread").isEnabled());
  await button("Close").click();
  await page.route("**/api/archiveIndex", (route) =>
    route.fulfill({ status: 400, body: "Unavailable" }),
  );
  await open();
  await choose(environment, "lab");
  await dialog.getByText("Could not load archived threads").waitFor();
  assert.deepEqual(errors, []);
});
