import { afterEach, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { openVsxFixture, pack, type Published } from "@w-code/testing/openVsxFixture";
import { freeId, isCustomTheme, type ThemeEntry } from ".";
import { maxThemeFile, parseTheme } from "./files";
import { downloadThemes, openVsx, RegistryError, searchThemes, ThemeRegistry } from "./openVsx";
import { parseVsix } from "./vsix";

let registry: ReturnType<typeof openVsxFixture> | undefined;
afterEach(() => registry?.stop());
function publish(...published: Published[]) {
  registry = openVsxFixture(published);
  return openVsx(registry.origin);
}
const night = {
  colors: { "editor.background": "#101820", "editor.foreground": "#d8e4ec" },
  tokenColors: [{ scope: "keyword", settings: { foreground: "#ff9e64" } }],
};
const themes = [{ label: "Harbor Night", uiTheme: "vs-dark", path: "./themes/night.json" }];
const harbor = { id: "harbor.theme-harbor", title: "Harbor", themes };

test("a broken manifest does not hide other themes, but a failed checksum cancels the archive", async () => {
  let released = false;
  const layer = Layer.succeed(ThemeRegistry, {
    origin: "https://registry.invalid",
    read(path) {
      if (path.includes("/search?"))
        return Effect.succeed(
          Buffer.from(
            JSON.stringify({
              extensions: ["broken", "working"].map((name) => ({
                name,
                namespace: "demo",
                version: "1",
              })),
            }),
          ),
        );
      if (path.endsWith(".vsix"))
        return Effect.never.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              released = true;
            }),
          ),
        );
      if (path.endsWith(".sha256") || path.includes("/broken/"))
        return Effect.fail(new RegistryError("unavailable"));
      return Effect.succeed(Buffer.from(JSON.stringify({ license: "MIT", contributes: { themes } })));
    },
  });
  const found = await Effect.runPromise(searchThemes("demo", "rating").pipe(Effect.provide(layer)));
  expect(found.map((item) => item.id)).toEqual(["demo.working"]);
  await expect(
    Effect.runPromise(downloadThemes("demo.working", "1").pipe(Effect.provide(layer))),
  ).rejects.toThrow("unavailable");
  expect(released).toBe(true);
});

test("a search lists open source color themes and leaves out the rest", async () => {
  const store = publish(
    { ...harbor, downloads: 5, description: "Calm" },
    { id: "a.harbor-icons", title: "Harbor icons" },
    { ...harbor, id: "b.closed", title: "Harbor closed", license: "SEE LICENSE IN LICENSE.txt" },
    { ...harbor, id: "c.popular", title: "Harbor popular", downloads: 90 },
  );
  const found = await store.search(" harbor ", "downloadCount");
  expect(found.map((item) => item.id)).toEqual(["c.popular", "harbor.theme-harbor"]);
  expect(found[1]).toEqual({
    id: "harbor.theme-harbor",
    version: "1.2.0",
    name: "Harbor",
    publisher: "harbor",
    description: "Calm",
    downloads: 5,
    icon: registry!.origin + "/api/harbor/theme-harbor/1.2.0/file/icon.svg",
    source: "https://github.com/harbor/theme-harbor.git",
  });
  expect(await store.search("nothing like it", "rating")).toEqual([]);
});

test("a download gives themes that can be saved", async () => {
  const store = publish({ ...harbor, files: { "themes/night.json": night } });
  const [theme] = await store.themes("harbor.theme-harbor", "1.2.0");
  expect(theme.name).toBe("Harbor Night");
  expect(theme.dark!.colors.canvas).toBe("#101820");
  expect(theme.dark!.syntax!.keyword).toBe("#ff9e64");
  expect(isCustomTheme({ ...theme, id: freeId(theme.name, {}) } as ThemeEntry)).toBe(true);
});

test("a damaged download, a missing one and a made-up id are refused", async () => {
  const store = publish({ ...harbor, files: { "themes/night.json": night } });
  registry!.damage(true);
  await expect(store.themes("harbor.theme-harbor", "1.2.0")).rejects.toThrow("damaged");
  await expect(store.themes("harbor.gone", "1.2.0")).rejects.toThrow("not available");
  for (const [id, version] of [
    ["../../x.y", "1.2.0"],
    ["harbor.theme-harbor", "../1"],
    ["harbor", "1.2.0"],
  ])
    await expect(store.themes(id, version)).rejects.toThrow("Unknown theme extension");
  registry!.stop();
  await expect(store.search("harbor", "rating")).rejects.toThrow("Could not reach Open VSX.");
});

const vsix = (list: object[], files: Record<string, string>) =>
  parseVsix(
    pack({ "extension/package.json": JSON.stringify({ contributes: { themes: list } }), ...files }),
  );

test("only colors come out of a package", () => {
  const sly = { version: 1, css: "* { display: none }", cssOn: true, id: "midnight", ...night };
  const [theme] = vsix(themes, { "extension/themes/night.json": JSON.stringify(sly) });
  expect(Object.keys(theme).sort()).toEqual(["dark", "name"]);
});

test("a theme is read together with the files it builds on", () => {
  const found = vsix(
    [
      { label: "%name%", uiTheme: "vs", path: "themes/soft-day.json" },
      { label: "Old", uiTheme: "vs-dark", path: "themes/old.tmTheme" },
    ],
    {
      "extension/themes/soft-day.json": `{ // the day
        "include": "../base/day.json", "colors": { "editor.foreground": "#222222" }, }`,
      "extension/base/day.json": JSON.stringify({
        colors: { "editor.background": "#fafafa", "editor.foreground": "#000000" },
        tokenColors: "./day.tmTheme",
      }),
      "extension/base/day.tmTheme": `<plist version="1.0"><dict><key>settings</key><array>
        <dict><key>scope</key><string>string</string>
          <key>settings</key><dict><key>foreground</key><string>#118844</string></dict></dict>
        </array></dict></plist>`,
      "extension/themes/old.tmTheme": `<?xml version="1.0"?><!-- <key>x</key> --><plist><dict>
        <key>name</key><string>Old</string><key>settings</key><array><dict><key>settings</key><dict>
        <key>background</key><string>#201020</string></dict></dict></array></dict></plist>`,
    },
  );
  expect(found.map((theme) => theme.name)).toEqual(["Soft Day", "Old"]);
  expect(found[0].light!.colors).toMatchObject({ canvas: "#fafafa", text: "#222222" });
  expect(found[0].light!.syntax!.string).toBe("#118844");
  expect(found[1].dark!.colors.canvas).toBe("#201020");
});

test("a theme that loops, is missing or unpacks to too much is left out", () => {
  const listed = ["loop", "gone", "huge", "night"].map((name) => ({
    label: name,
    path: `./${name}.json`,
  }));
  const found = vsix([...listed, { label: "No path" }, { path: "../../../etc/passwd" }], {
    "extension/loop.json": JSON.stringify({ include: "./loop.json", ...night }),
    "extension/huge.json": JSON.stringify(night) + " ".repeat(maxThemeFile),
    "extension/night.json": JSON.stringify(night),
  });
  expect(found.map((theme) => theme.name)).toEqual(["night"]);
  expect(() => parseVsix(Buffer.from("not an archive"))).toThrow();
});

test("a file made to be slow to read is refused at once", () => {
  const started = performance.now();
  for (const part of ["/*", '"\\', '\\"', '{"a'])
    expect(() => parseTheme(part.repeat(80_000))).toThrow("not valid JSON");
  expect(performance.now() - started).toBeLessThan(2000);
});
