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
