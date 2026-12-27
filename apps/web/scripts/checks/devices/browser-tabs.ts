// Run after build:web. What new tabs of the built-in browser start with, the pages they offer and a
// screenshot of one.
import assert from "node:assert/strict";
import { html, inBrowserPane } from "@w-code/testing/browserPane";

const planner = `<!doctype html><title>Orbit planner</title><style>html{color-scheme:light dark}
  body{margin:0;font:15px/1.5 system-ui;background:#2a5a3c;color:#fff;padding:30px}</style>
  <h1>Orbit planner</h1><p>Three orbits share the window at 14:20.</p>`;
const size = `<!doctype html><title>Size</title><script>
  document.title=innerWidth+' x '+innerHeight+(matchMedia('(prefers-color-scheme: dark)').matches?' dark':' light')</script>`;

await inBrowserPane(
  "tabs",
  (_, { pathname, searchParams }) =>
    pathname === "/find"
      ? html(`<!doctype html><title>Results for ${searchParams.get("words")}</title>`)
      : pathname === "/size"
        ? html(size)
        : html(planner),
  async ({ page, pane, site, errors, button, go, shot }) => {
    await go("/", "Orbit planner");
    await button("Screenshot").click();
    const chip = page
      .locator(".chat-files")
      .getByRole("button", { name: "Screenshot · Orbit planner", exact: true });
    await chip.waitFor();
    // The picture in the message shows the page.
    await chip.locator("img").evaluate(async (picture: HTMLImageElement) => {
      await picture.decode();
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      context.drawImage(picture, 0, 0);
      const [r, g, b] = context.getImageData(5, 5, 1, 1).data;
      if (Math.hypot(r - 42, g - 90, b - 60) > 14) throw Error(`It shows ${[r, g, b]}`);
    });
    // It is a small preview. The whole picture opens from it.
    await chip.click();
    const viewer = page.getByRole("dialog");
    await viewer.locator("img").evaluate(async (picture: HTMLImageElement) => {
      await picture.decode();
      if (picture.naturalWidth < 400) throw Error(`It is ${picture.naturalWidth} wide`);
    });
    await shot("screenshot");
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });

    // Settings for new tabs, and a search page of one's own.
    assert.deepEqual(errors, []);
    const connect = page.waitForResponse((response) => response.url().endsWith("/api/connect"));
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    // They ask for W Connect, which this host does not have.
    assert.equal((await connect).status(), 400);
    const choose = async (name: string, option: string) => {
      await page.getByRole("combobox", { name, exact: true }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await page.locator(".pref-nav").getByRole("button", { name: "Browser", exact: true }).click();
    await page.getByRole("heading", { name: "Browsing" }).scrollIntoViewIfNeeded();
    await choose("Search engine", "Custom");
    const address = page.getByRole("textbox", { name: "Custom search URL" });
    await address.fill("https://find.test/");
    await address.press("Enter");
    await page.getByText(/Searches use DuckDuckGo until then/).waitFor();
    await address.fill(site.url.origin + "/find?words=%s");
    await address.press("Enter");
    await page.getByRole("button", { name: "Advanced", exact: true }).click();
    await choose("Default browser viewport", "iPhone 12 Pro 390 × 844");
    await page.getByLabel("Rotate to landscape").click();
    assert.equal(await page.getByLabel("Default viewport width").inputValue(), "844");
    await page.getByLabel("Rotate to portrait").click();
    await choose("Default browser appearance", "Dark");
    await choose("Browser recording frame rate", "60 fps");
    await page.screenshot({ path: "artifacts/browser/tabs/settings.png" });
    await page.keyboard.press("Escape");
    assert.equal(errors.splice(0).length, 1);

    await page.emulateMedia({ colorScheme: "light" });
    await button("New tab").click();
    const recent = pane.locator(".wb-servers .row").getByRole("button", { name: /^Orbit planner/ });
    await recent.waitFor();
    await recent.hover();
    await shot("start", { looks: true });
    await pane.getByRole("textbox", { name: "Address" }).fill("low orbits");
    await page.keyboard.press("Enter");
    await pane.getByRole("tab", { name: "Results for low orbits" }).waitFor();
    await pane.getByRole("textbox", { name: "Address" }).fill(site.url.host + "/size");
    await page.keyboard.press("Enter");
    await pane.getByRole("tab", { name: "390 x 844 dark" }).waitFor();

    await button("New tab").click();
    await recent.hover();
    await button("Forget Orbit planner").click();
    await recent.waitFor({ state: "detached" });
    await pane.getByRole("button", { name: /^Results for low orbits/ }).click();
    await pane.getByRole("tab", { name: "Results for low orbits", selected: true }).waitFor();
  },
  { desktop: true },
);
