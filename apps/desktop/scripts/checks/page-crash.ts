// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. When the page in the window crashes, its own
// Close button is gone with it. The window then loads the page again, and the turn that ran goes
// on. The agent is a simulator.
import { strict as assert } from "node:assert";
import { delimiter, join } from "node:path";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fixture } from "@w-code/testing/fixture";
import { discard, eventually, openApp } from "../nativeWindow";

const { profile, root } = await fixture();
const tools = join(profile, "tools");
await fakeProgram(tools, "codex", "codex", "hang");
const app = await openApp(profile, {
  WCB_FOLDER: root,
  PATH: tools + delimiter + process.env.PATH,
});
try {
  const page = await app.page();
  await page.getByLabel("Message agent").fill("Keep working");
  await page.getByLabel("Send message").click();
  await page.getByLabel("Stop").first().waitFor();
  const crashed = page.waitForEvent("crash");
  const session = await page.context().newCDPSession(page);
  void session.send("Page.crash").catch(() => {});
  await crashed;

  const again = await eventually(
    "the page is back",
    async () => {
      const next = await app.page().catch(() => undefined);
      const alive = next?.getByLabel("Stop").first().waitFor({ timeout: 1000 });
      return alive?.then(
        () => next,
        () => undefined,
      );
    },
    45_000,
  );
  assert.equal(await again.getByText("Keep working", { exact: true }).count(), 1);
  console.log("A crashed page came back, and its turn went on.");
} finally {
  app.stop();
  await discard(profile);
}
