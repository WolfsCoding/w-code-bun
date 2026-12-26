// Run after build:web. Private tabs and profiles of the built-in browser, each with its own cookies.
import { html, inBrowserPane } from "@w-code/testing/browserPane";

await inBrowserPane(
  "profiles",
  (request, { pathname }) => {
    if (pathname !== "/") return;
    const visits = 1 + Number(/visits=(\d+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? 0);
    const response = html(`<!doctype html><title>Visit ${visits}</title><style>
      body{margin:0;font:15px/1.5 system-ui;background:#f4f6fb;color:#1c2330;padding:30px}</style>
      <h1>Visit ${visits}</h1><p>This site counts with a cookie.</p>`);
    response.headers.append("set-cookie", `visits=${visits}; Max-Age=86400`);
    return response;
  },
  async ({ page, pane, site, button, go, shot }) => {
    const address = pane.getByRole("textbox", { name: "Address" });
    const from = async (item: string) => {
      await button("Private tab and profiles").click();
      await page.getByRole("menuitem", { name: item, exact: true }).click();
    };
    const visit = async (title: string) => {
      await address.fill(site.url.host);
      await page.keyboard.press("Enter");
      await pane.getByRole("tab", { name: title, selected: true }).waitFor();
    };
    const profile = (name: string) => pane.getByRole("note", { name: "Profile" }).getByText(name);
    await go("/", "Visit 1");

    await from("New private tab");
    await pane.getByText("Private tab", { exact: true }).waitFor();
    await shot("private", { looks: true });
    await visit("Visit 1");
    await profile("Private").waitFor();
    await button("Close Visit 1").last().click();

    await from("Manage profiles…");
    const dialog = page.getByRole("dialog", { name: "Browser profiles" });
    for (const name of ["Work", "Client"]) {
      await dialog.getByRole("textbox", { name: "New profile" }).fill(name);
      await page.keyboard.press("Enter");
      await dialog.getByRole("textbox", { name: "Name of " + name }).waitFor();
    }
    await dialog.getByRole("textbox", { name: "Name of Client" }).fill("Orbit client");
    await page.keyboard.press("Enter");
    await dialog.getByRole("textbox", { name: "Name of Orbit client" }).waitFor();
    await shot("manage", { looks: true });
    await dialog.getByRole("button", { name: "Close" }).click();

    await button("Private tab and profiles").click();
    await shot("menu", { looks: true });
    await page.getByRole("menuitem", { name: "New tab in Work" }).click();
    await pane.getByRole("tab", { name: "New tab", selected: true }).waitFor();
    await visit("Visit 1");
    await profile("Work").waitFor();
    await shot("work", { looks: true });
    await visit("Visit 2");

    // Removing a profile takes its tabs along and asks first.
    await from("Manage profiles…");
    await dialog.getByRole("button", { name: "Remove Work" }).click();
    await shot("remove");
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Name of Work" }).waitFor({ state: "detached" });
    await dialog.getByRole("button", { name: "Close" }).click();
    await pane.getByRole("tab", { name: "Visit 1", selected: true }).waitFor();
    await pane.getByRole("tab", { name: "Visit 2" }).waitFor({ state: "detached" });
    await visit("Visit 2");
  },
);
