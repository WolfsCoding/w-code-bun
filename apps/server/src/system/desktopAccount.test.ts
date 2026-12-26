import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.skipIf(process.platform !== "win32")(
  "a second start on a profile in use leaves the first app's waiting sign-in alone",
  async () => {
    const profile = await mkdtemp(join(tmpdir(), "wcb-desktop-"));
    // The real registry, on a made-up scheme. Never w-code:.
    const scheme = "wcb-test-" + crypto.randomUUID();
    const args = JSON.stringify([profile, join(profile, "web"), join(profile, "state.sqlite"), scheme]);
    const { WCB_VERIFY: _, ...env } = process.env;
    const apps: Bun.Subprocess[] = [];
    const start = () => {
      const app = Bun.spawn(
        [
          process.execPath,
          "-e",
          `import { desktopAccount } from ${JSON.stringify(join(import.meta.dir, "desktopAccount.ts"))};
          try {
            desktopAccount(...${args});
            console.log("started");
            setInterval(() => {}, 60000);
          } catch (error) {
            console.log(error.message);
            process.exit(1);
          }`,
        ],
        { env, stdout: "pipe", stderr: "inherit" },
      );
      apps.push(app);
      return app;
    };
    const said = async (app: ReturnType<typeof start>) =>
      new TextDecoder().decode((await app.stdout.getReader().read()).value);
    const first = start();
    try {
      expect(await said(first)).toContain("started");
      // As the first app's account leaves it while its sign-in waits for the browser.
      const waiting = join(profile, "connect-callback");
      writeFileSync(waiting, "4321");
      const second = start();
      expect(await said(second)).toContain("already running with this profile");
      expect(await second.exited).toBe(1);
      expect(readFileSync(waiting, "utf8")).toBe("4321");
    } finally {
      for (const app of apps) app.kill();
      await Promise.all(apps.map((app) => app.exited));
      Bun.spawnSync(["reg.exe", "delete", "HKCU\\Software\\Classes\\" + scheme, "/f"]);
      await rm(profile, { recursive: true, force: true });
    }
  },
  20000,
);
