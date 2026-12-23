import { expect, test } from "bun:test";
import { appPage, appPolicy, appUri, callableByApp } from "./app";

const mimeType = "text/html;profile=mcp-app";

test("reads the page and who may call a tool from its metadata", () => {
  expect(appUri({ ui: { resourceUri: "ui://a/b" } })).toBe("ui://a/b");
  expect(appUri({ "ui/resourceUri": "ui://a/b" })).toBe("ui://a/b");
  for (const meta of [undefined, null, {}, { ui: { resourceUri: "https://a" } }, { ui: 1 }])
    expect(appUri(meta)).toBe(undefined);
  expect(callableByApp(undefined)).toBe(true);
  expect(callableByApp({ ui: { visibility: ["model", "app"] } })).toBe(true);
  expect(callableByApp({ ui: { visibility: ["model"] } })).toBe(false);
});

test("takes only an app's own page out of a resource", () => {
  const blob = Buffer.from("<p>Grün").toString("base64");
  expect(appPage([{ uri: "ui://a", mimeType, blob }], "ui://a")?.html).toBe("<p>Grün");
  for (const content of [
    { uri: "ui://b", mimeType, text: "<p>" },
    { uri: "ui://a", mimeType: "text/html", text: "<p>" },
    { uri: "ui://a", mimeType, text: " " },
    { uri: "ui://a", mimeType, text: "x".repeat(6 * 1024 * 1024) },
    null,
  ])
    expect(appPage([content], "ui://a")).toBe(undefined);
  expect(appPage("<p>", "ui://a")).toBe(undefined);
});

test("lets an app name plain domains only, and never the host", () => {
  const host = "127.0.0.1:4000";
  const connect = (...connectDomains: unknown[]) =>
    appPolicy({ connectDomains }, host).find((rule) => rule.startsWith("connect-src"));
  expect(connect("https://a.example", "wss://*.b.example:8443", "http://localhost:3000")).toBe(
    "connect-src https://a.example wss://*.b.example:8443 http://localhost:3000",
  );
  for (const bad of [
    "*",
    "https:",
    "'self'",
    "data:",
    "https://a.example; script-src *",
    "https://a.example/path",
    "https://a@b.example",
    "file:///C:/",
    1,
    // All of these are this computer's address of the host.
    "http://127.0.0.1:4000",
    "ws://127.0.0.1:4000",
    "http://127.1:4000",
    "http://2130706433:4000",
    "http://0x7f000001:4000",
  ])
    expect(connect(bad)).toBe("connect-src 'none'");
});
