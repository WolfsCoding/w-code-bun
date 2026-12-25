import type { Locator, Page } from "playwright";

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

/** Picks an option of the app's Select by value. */
export async function choose(select: Locator, value: string) {
  await select.click();
  await select
    .page()
    .locator(`[role="option"][data-value=${JSON.stringify(value)}]`)
    .click();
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
