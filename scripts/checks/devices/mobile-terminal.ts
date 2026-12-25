// Run after build:web, and after `bun run web` in apps/mobile. A phone in the terminal of a real
// host. Screenshots go to the folder given, or artifacts/mobile.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { computer, phoneApp, phoneNetwork } from "../../fixtures/phoneApp";

const windows = process.platform === "win32";
// The Command Prompt keeps no history file, where PowerShell would add to the user's.
const shell = windows ? "Command Prompt" : "Shell";
const sum = windows ? "set /a 6*7" : "echo $((6*7))";
const prompt = windows ? "prompt $e[1;31mred$e[0m$g" : "PS1='\\e[1;31mred\\e[0m>'";

const app = await phoneApp(resolve(process.argv[2] ?? "artifacts/mobile"));
const { phone, button, row, shot, pairWith } = app;
const desk = await computer("Desk", { terminal: true, run: async () => {} });
await desk.access({ type: "network", mode: "lan" });
const { code } = await desk.access({ type: "code" });
const link = new URL(code!.links.find(({ url }) => url.startsWith("http://127.0.0.1:"))!.url);
const near = phoneNetwork(link.origin);
const back = () => button(phone, "Back").click();
const text = (value: string | RegExp) =>
  phone.getByText(value, { exact: typeof value === "string" }).first();
const keyboard = phone.getByLabel("Type into the terminal");
const type = async (line: string) => {
  await keyboard.pressSequentially(line);
  await keyboard.press("Enter");
};

try {
  await phone.goto(app.url);
  await pairWith(near.url + "/pair" + link.hash, "Connect without encryption");
  await button(phone, "Connect without encryption").click();
  await row("Improve project search").click();
  await button(phone, "Menu").click();
  await row("Terminal").click();
  await row(shell).waitFor();
  await shot(phone, "40-shells");
  await row(shell).click();

  // What is typed reaches the shell as keys, and Backspace and Enter do too.
  await keyboard.waitFor({ state: "attached" });
  await type(prompt);
  await text("red").waitFor();
  const painted = await text("red").evaluate((element) => getComputedStyle(element).color);
  assert.equal(painted, "rgb(255, 163, 160)");
  await keyboard.pressSequentially(sum + "xx");
  await keyboard.press("Backspace");
  await keyboard.press("Backspace");
  await keyboard.press("Enter");
  await text(/42/).waitFor();
  // The last command again, with a key phones do not have.
  await button(phone, "Up").click();
  await keyboard.press("Enter");
  await phone.waitForFunction(() => document.body.innerText.match(/42/g)?.length === 2);
  await shot(phone, "41-terminal");

  // With less room, the end of the screen stays in sight.
  await phone.setViewportSize({ width: 390, height: 440 });
  await text(/42/).waitFor();
  await shot(phone, "42-with-keyboard");
  await phone.setViewportSize({ width: 390, height: 844 });

  // It runs on while the phone is elsewhere.
  await back();
  await text("Running").waitFor();
  await row("1. " + shell).click();
  await text(/42/).waitFor();
  await type("exit 3");
  await text("Process exited with code 3").waitFor();
  await shot(phone, "43-exited");
  await button(phone, "Start again").click();
  await keyboard.waitFor({ state: "attached" });
  await button(phone, "Menu").click();
  await shot(phone, "44-shell-menu");
  await row("Select text").click();
  await text("Hold to select").waitFor();
  await phone.getByLabel("Close").click({ position: { x: 5, y: 5 } });
  await button(phone, "Menu").click();
  await button(phone, /^End.*Stops/).click();
  await text("Start").waitFor();
  assert.equal(await phone.getByText("Running", { exact: true }).count(), 0);

  assert.deepEqual(app.errors, []);
  console.log("The terminal of the phone app works.");
} catch (error) {
  await shot(phone, "failed-terminal");
  console.error(app.errors);
  throw error;
} finally {
  await app.close();
  await near.close();
  await desk.close().catch(console.warn);
}
