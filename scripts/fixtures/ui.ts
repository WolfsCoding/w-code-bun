import type { Locator, Page } from "playwright";

/** Finds elements by the exact text of their tooltip. A bare data-tip shows the aria-label. */
export function tip(scope: Page | Locator, text: string) {
  const value = JSON.stringify(text);
  return scope.locator(`[data-tip=${value}], [data-tip="true"][aria-label=${value}]`);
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
