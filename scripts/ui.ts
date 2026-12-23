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
