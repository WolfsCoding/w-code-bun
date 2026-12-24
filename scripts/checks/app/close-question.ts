// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. Closing the window asks first while an agent
// or a program in a terminal runs, and not for a shell that waits for a command. The agent is a
// simulator. WCB_CLOSE_SHOTS=<folder> also saves a picture of the question.
import { strict as assert } from "node:assert";
import { mkdir } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fakeProgram } from "../../../packages/agents/fixtures/program";
import { fixture } from "../../fixtures/fixture";
import { discard, eventually, openApp } from "../../fixtures/nativeWindow";
import { terminalPage } from "../../fixtures/terminalPage";
import { tip } from "../../fixtures/ui";

const { profile, root } = await fixture();
const tools = join(profile, "tools");
await fakeProgram(tools, "codex", "codex", "hang");
let app: Awaited<ReturnType<typeof openApp>> | undefined;
const start = async () => {
  app = await openApp(profile, {
    WCB_FOLDER: root,
    PATH: tools + delimiter + process.env.PATH,
  });
  const page = await app.page();
  await page.locator(".composer").first().waitFor();
  return { window: app, page, ...terminalPage(() => page) };
};
const openTerminal = "Control+j";
try {
  {
    const { window, page, output } = await start();
    await page.keyboard.press(openTerminal);
    await output("orbit>");
    window.close();
    await window.ended();
  }
  {
    const { window, page, command, output } = await start();
    await page.keyboard.press(openTerminal);
    await output("orbit>");
    await command("ping.exe -n 60 127.0.0.1");
    await output("127.0.0.1:");
    const draft = page.getByLabel("Message agent");
    await draft.fill("Keep working");
    await page.getByLabel("Send message").click();
    await page.getByLabel("Stop").first().waitFor();

    await tip(page, "Close").and(page.locator("[data-window-action]")).click();
    let box = await eventually("the question", window.box);
    assert.deepEqual(box.buttons, ["Cancel", "Close"]);
    const shots = process.env.WCB_CLOSE_SHOTS;
    if (shots) {
      await mkdir(shots, { recursive: true });
      box.capture(join(shots, "question.png"));
    }
    box.press("Cancel");
    await eventually("the question is gone", () => !window.box());
    await page.getByLabel("Stop").first().waitFor();

    window.close();
    box = await eventually("the question comes again", window.box);
    box.press("Close");
    await window.ended();
  }
  console.log("Closing asks while an agent or a program in a terminal runs, and only then.");
} finally {
  app?.stop();
  await discard(profile);
}
