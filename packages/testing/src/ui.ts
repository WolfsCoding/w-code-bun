import type { Locator, Page } from "playwright";

/** Open the current thread's context menu from its title. */
export const threadActions = (page: Page) =>
  page.locator('.chat-head > strong[aria-haspopup="menu"]').click({ button: "right" });

export async function forkThread(page: Page) {
  await threadActions(page);
  await page.getByRole("menuitem", { name: "Fork thread with context" }).click();
}

/**
 * Finds elements by the text of their tooltip. A bare data-tip shows the aria-label, and a
 * tooltip can go on after it with " · " and a hint.
 */
export function tip(scope: Page | Locator, text: string) {
  const value = JSON.stringify(text);
  const more = JSON.stringify(text + " · ");
  return scope.locator(
    `[data-tip=${value}], [data-tip="true"][aria-label=${value}], [data-tip^=${more}][aria-label=${value}]`,
  );
}

/**
 * Makes the page call its host with requests only, as it does when it gets no socket for them, so
 * that a check sees every call and can answer it.
 */
export const callOverRequests = (page: Page) =>
  page.routeWebSocket(/\/api\/calls/, (socket) => socket.close());

/** Picks an option of the app's Select by value. */
export async function choose(select: Locator, value: string) {
  await select.click();
  await select
    .page()
    .locator(`[role="option"][data-value=${JSON.stringify(value)}]`)
    .click();
}

/** Adds a provider on the open Providers page of Settings, which then shows its account. With
 * `configure` it is an agent of the user's own, whose command that enters. */
export async function addProvider(
  page: Page,
  provider: string,
  configure?: (dialog: Locator) => Promise<unknown>,
) {
  await page.getByRole("button", { name: "Add provider", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add provider", exact: true });
  const step = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  if (configure) {
    await step("Set up manually");
    await page.getByRole("menuitem", { name: "Run a local command" }).click();
    await dialog.getByLabel("Name", { exact: true }).fill(provider);
    await configure(dialog);
  } else {
    await dialog.getByText(provider, { exact: true }).click();
    await step("Next");
  }
  await step("Add provider");
  await dialog.waitFor({ state: "detached" });
}

/** The draft in the message box, as the Markdown the agent would get. */
export const draftOf = (composer: Locator) =>
  composer.evaluate((node) => (node as unknown as { value: string }).value);

/** Switches the app to its light look, which a reload shows. */
export async function lightMode(page: Page) {
  await page.evaluate(() =>
    fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "light" }]),
    }),
  );
  await page.reload();
  await page.locator('.workbench[data-theme="light"]').waitFor();
}
/** Shows the workbench in light colors and in a narrow window without the sidebar, and back again. */
export async function inLight(page: Page, hostUrl: string, look: () => Promise<unknown>) {
  const { origin, hash } = new URL(hostUrl);
  const size = page.viewportSize()!;
  const main = page.locator(".workbench");
  async function mode(name: "light" | "dark") {
    await fetch(origin + "/api/preferences", {
      method: "POST",
      headers: { origin, authorization: "Bearer " + hash.slice(1) },
      body: JSON.stringify(["device", { mode: name }]),
    });
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await page.waitForFunction(
      (light) =>
        (document.querySelector(".workbench")!.getAttribute("data-theme") === "light") === light,
      name === "light",
    );
  }
  await mode("light");
  await page.setViewportSize({ width: 620, height: 800 });
  await main.press("Control+B");
  await look();
  await main.press("Control+B");
  await page.setViewportSize(size);
  await mode("dark");
}

/** Waits for a notice and closes it, as it covers what is below it. */
export async function dismiss(page: Page, text: string) {
  const notice = page.locator(".notice", { hasText: text });
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await notice.waitFor({ state: "detached" });
}
