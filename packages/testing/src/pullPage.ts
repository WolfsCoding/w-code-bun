// The Pull Requests page of the real host on a GitHub in memory, for the pull request checks.
// They run after build:web and take a folder to keep the screenshots in. WCB_LIGHT takes them in the
// light theme.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost, type HostOptions } from "@w-code/server";
import { fakeGithub, repository, type FakePull } from "./fakeGithub";
import { fixture } from "./fixture";
import { tip } from "./ui";
import { repoPath } from "./repo";

const noRun: HostOptions["run"] = async () => {
  throw Error("Unexpected agent run");
};
/** With `clock`, the timers of the page can be moved by hand. */
export async function pullPage(
  pulls: FakePull[],
  check: (page: PullPage) => Promise<void>,
  {
    clock = false,
    prepare,
    ...options
  }: Pick<HostOptions, "run" | "generate" | "terminal"> & {
    clock?: boolean;
    /** Fills the repository before the app opens it. */
    prepare?: (root: string, profile: string) => Promise<void>;
  } = {},
) {
  const project = await fixture();
  const git = (...args: string[]) =>
    assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0, args.join(" "));
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  await prepare?.(project.root, project.profile);
  const github = await fakeGithub(project.profile, pulls);
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: noRun,
    ...options,
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
    page.setDefaultTimeout(6000);
    if (clock) await page.clock.install();
    const errors: string[] = [];
    page.on("pageerror", (e) => {
      if (e.message !== "Canceled") errors.push(e.message);
    });
    await page.goto(host.url);
    if (process.env.WCB_LIGHT) {
      await page.getByRole("navigation", { name: "Pages" }).waitFor();
      await page.keyboard.press("Control+,");
      const settings = page.getByRole("dialog", { name: "Settings" });
      await settings.getByRole("button", { name: "Appearance", exact: true }).click();
      await settings.getByRole("button", { name: "Light", exact: true }).click();
      await page.locator('.workbench[data-theme="light"]').waitFor();
      await page.keyboard.press("Escape");
    }
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Pull Requests", exact: true })
      .click();
    await check(tools(page, github, project.root));
    assert.deepEqual(errors, []);
    if (process.env.WCB_GRAPHQL_LOG)
      await Bun.write(
        process.env.WCB_GRAPHQL_LOG,
        JSON.stringify(Object.fromEntries(github.documents), null, 1),
      );
  } finally {
    await browser.close();
    await host.close();
    github.close();
    // A gh call that still ends keeps its folder on Windows. That must not hide why a check failed.
    await rm(project.profile, { recursive: true, force: true }).catch(console.warn);
  }
}

type PullPage = ReturnType<typeof tools>;
function tools(
  page: import("playwright").Page,
  github: Awaited<ReturnType<typeof fakeGithub>>,
  root: string,
) {
  const detail = page.locator(".pr-detail");
  const actions = detail.locator(".pr-actions");
  const row = (number: number) =>
    page.locator(".pr-row").filter({ has: page.getByText("#" + number, { exact: true }) });
  return {
    page,
    github,
    /** The project's checkout, whose origin is the fake repository. */
    root,
    detail,
    actions,
    row,
    button: (name: string) => actions.getByRole("button", { name, exact: true }),
    last: () => github.writes.at(-1),
    async open(number: number) {
      await row(number).click();
      await detail.getByRole("link", { name: "#" + number }).waitFor();
    },
    async tab(name: string) {
      await detail
        .getByRole("group", { name: "Pull request tabs" })
        .getByRole("button", { name, exact: true })
        .click();
    },
    async menu(title: string, item: string) {
      await tip(actions, title).click();
      await page.locator(".pr-menu:popover-open").getByText(item, { exact: true }).click();
    },
    async refresh() {
      const read = page.waitForResponse((response) => response.url().endsWith("/api/pull"));
      await tip(detail, "Refresh pull request").click();
      await (await read).finished();
      await page.locator('.pr-detail[aria-busy="false"]').waitFor();
    },
    async shot(name: string) {
      const shots = process.argv[2];
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(2, 2);
      await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
    },
  };
}
