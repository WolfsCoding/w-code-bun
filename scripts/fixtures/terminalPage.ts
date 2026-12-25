import type { Page } from "playwright";

/** The end of the PowerShell prompt in a folder. */
export const promptIn = (folder: string) => `${folder} \ue0b4 ❯`;

/** Types into the terminals of a workbench page and reads what they show. */
export function terminalPage(current: () => Page) {
  const command = async (line: string) => {
    await current().locator(".term-session:visible textarea:focus").waitFor();
    await current().keyboard.insertText(line);
    await current().keyboard.press("Enter");
  };
  /** The text of the shells on screen, a string each. */
  const screens = () =>
    current()
      .locator(".term-session:visible .xterm-rows")
      .evaluateAll((all) => all.map((el) => (el as HTMLElement).innerText.replaceAll("\u00a0", " ")));
  /** Waits until as many of the shells on screen show the text. */
  async function output(text: string, times = 1) {
    const deadline = Date.now() + 7500;
    while ((await screens()).filter((screen) => screen.includes(text)).length !== times) {
      if (Date.now() > deadline)
        throw Error(`Expected ${times} × ${text} in:\n${(await screens()).join("\n---\n")}`);
      await current().waitForTimeout(50);
    }
  }
  /** The middle of the last place that shows the text. */
  async function find(text: string) {
    // Waits, since a row is empty for a moment while xterm draws it again.
    const found = await current().waitForFunction((text) => {
      const rows = [...document.querySelectorAll(".term-session .xterm-rows > div")].filter(
        (row) => row.getClientRects().length,
      );
      for (const row of rows.reverse()) {
        const start = row.textContent!.replaceAll("\u00a0", " ").lastIndexOf(text);
        if (start < 0) continue;
        const range = document.createRange();
        const nodes = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let at = 0;
        let begun = false;
        for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
          const { length } = node as globalThis.Text;
          if (!begun && start < at + length) {
            range.setStart(node, start - at);
            begun = true;
          }
          if (start + text.length <= at + length) {
            range.setEnd(node, start + text.length - at);
            break;
          }
          at += length;
        }
        const { left, top, width, height } = range.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
      }
      return null;
    }, text);
    return (await found.jsonValue())!;
  }
  const tab = (name: string) =>
    current().locator(".term-tab:visible").getByRole("button", { name, exact: true });
  return { command, screens, output, find, tab };
}
