// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. Closing the window asks first while an agent
// or a program in a terminal runs, and not for a shell that waits for a command. The agent is a
// simulator. WCB_CLOSE_SHOTS=<folder> also saves a picture of the question.
import { strict as assert } from "node:assert";
import { mkdir } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fixture } from "@w-code/testing/fixture";
import { discard, eventually, openApp } from "../nativeWindow";
import { promptIn, terminalPage } from "@w-code/testing/terminalPage";
import { tip } from "@w-code/testing/ui";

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
    await output(promptIn("orbit"));
    window.close();
    await window.ended();
  }
  {
    const { window, page, command, output } = await start();
    await page.keyboard.press(openTerminal);
    await output(promptIn("orbit"));
    await command("ping.exe -n 60 127.0.0.1");
    await output("127.0.0.1:");
    const draft = page.getByLabel("Message agent");
    await draft.fill("Keep working");
    await page.getByLabel("Send message").click();
    await page.getByLabel("Stop").first().waitFor();

    await tip(page, "Close").and(page.locator("[data-window-action]")).click();
    let box = await eventually("the question", window.box);
    assert.deepEqual(box.buttons, ["Cancel", "Close"]);
    const answered = await page.evaluate(() =>
      fetch("/", { signal: AbortSignal.timeout(3000) }).then(
        (response) => response.ok,
        () => false,
      ),
    );
    assert(answered, "The host stood still while the question was open");
    // Another click on Close leaves it at one question.
    window.close();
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
