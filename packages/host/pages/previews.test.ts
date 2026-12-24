import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fixture } from "../../../scripts/fixtures/fixture";
import type { PreviewFile } from "../../protocol";
import { startHost } from "../index";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
function api(method: string, ...args: unknown[]) {
  return fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
}
async function preview(path: string) {
  const response = await api("previewFile", root, path);
  expect(response.status).toBe(200);
  return (await response.json()) as PreviewFile;
}
beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  await Bun.write(join(root, "docs/a page.html"), "<h1>Page</h1>");
  await Bun.write(join(root, "docs/drawing.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  await Bun.write(join(root, "docs/paper.pdf"), "%PDF-1.4");
  await Bun.write(join(root, "docs/table.csv"), "0123456789");
  host = startHost({ ...project, assets: resolve(import.meta.dir, "../../../examples/frontend") });
  expect((await api("init")).ok).toBeTrue();
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
});

test("serves files from an origin of their own, under a secret address", async () => {
  const { url, size } = await preview("docs/a page.html");
  expect(size).toBe(13);
  const { origin, pathname } = new URL(url);
  expect(origin).not.toBe(host.origin);
  expect(url).not.toContain(new URL(host.url).hash.slice(1));
  expect(await (await fetch(url)).text()).toBe("<h1>Page</h1>");

  const [, key] = pathname.split("/");
  const statusOf = async (address: string, init?: RequestInit) => (await fetch(address, init)).status;
  expect(await statusOf(url.replace(key, crypto.randomUUID()))).toBe(404);
  expect(await statusOf(`${origin}/docs/a%20page.html`)).toBe(404);
  expect(await statusOf(url, { method: "POST" })).toBe(405);
  expect(await statusOf(url, { headers: { host: "example.com" } })).toBe(403);
});

test("stays inside the workspace and ends with it", async () => {
  await Bun.write(join(project.profile, "outside/secret.txt"), "secret");
  await mkdir(join(root, "docs"), { recursive: true });
  await symlink(join(project.profile, "outside"), join(root, "docs/link"), "junction");
  const { url } = await preview("docs/table.csv");
  const base = url.slice(0, url.indexOf("docs/"));
  for (const path of ["docs/link/secret.txt", "..%2Foutside%2Fsecret.txt", "docs", ".git/config", "%zz"])
    expect((await fetch(base + path)).status).toBe(404);
  expect((await api("previewFile", root, "docs/link/secret.txt")).ok).toBeFalse();

  expect((await api("removeProject", root)).ok).toBeTrue();
  expect((await fetch(url)).status).toBe(404);
});

test("serves the copy of an attached file, and nothing else of the profile", async () => {
  const upload = crypto.randomUUID();
  const sent = await fetch(
    `${host.origin}/api/attach?${new URLSearchParams({ upload, name: "a b.txt", offset: "0" })}`,
    {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: "attached",
    },
  );
  const path: string = await sent.json();
  const file: PreviewFile = await (await api("attachmentFile", path)).json();
  expect(file.size).toBe(8);
  expect(await (await fetch(file.url)).text()).toBe("attached");
  expect((await api("attachmentFile", project.database)).ok).toBeFalse();
  expect((await fetch(file.url.replace("a%20b.txt", "..%2F..%2Fstate.sqlite"))).status).toBe(404);
});

test("limits what each kind of file may do in the page", async () => {
  const headersOf = async (path: string) => (await fetch((await preview(path)).url)).headers;
  const page = await headersOf("docs/a page.html");
  const policy = page.get("content-security-policy")!;
  expect(policy).toStartWith("sandbox allow-scripts;");
  expect(policy).not.toContain("allow-same-origin");
  expect(policy).not.toMatch(/ http:[ ;]/);
  expect(policy).toEndWith("frame-ancestors " + host.origin);
  expect(page.get("access-control-allow-origin")).toBe(host.origin);
  expect(page.get("referrer-policy")).toBe("no-referrer");
  expect(page.get("x-content-type-options")).toBe("nosniff");

  const drawing = await headersOf("docs/drawing.svg");
  expect(drawing.get("content-type")).toBe("image/svg+xml");
  expect(drawing.get("content-security-policy")).toStartWith("sandbox; default-src 'none';");
  const table = await headersOf("docs/table.csv");
  expect(table.get("content-type")).toBe("application/octet-stream");
  const paper = await headersOf("docs/paper.pdf");
  expect(paper.get("content-type")).toBe("application/pdf");
  expect(paper.get("content-security-policy")).toBe("frame-ancestors " + host.origin);
});

test("serves parts of a file", async () => {
  const { url } = await preview("docs/table.csv");
  const part = async (range: string) => {
    const response = await fetch(url, { headers: { range } });
    return [response.status, response.headers.get("content-range"), await response.text()];
  };
  expect(await part("bytes=2-4")).toEqual([206, "bytes 2-4/10", "234"]);
  expect(await part("bytes=7-")).toEqual([206, "bytes 7-9/10", "789"]);
  expect(await part("bytes=-3")).toEqual([206, "bytes 7-9/10", "789"]);
  expect(await part("bytes=0-99")).toEqual([206, "bytes 0-9/10", "0123456789"]);
  expect(await part("bytes=10-")).toEqual([416, "bytes */10", ""]);
});

test("gives a changed file a new address", async () => {
  const { url } = await preview("docs/table.csv");
  expect((await preview("docs/table.csv")).url).toBe(url);
  await Bun.write(join(root, "docs/table.csv"), "changed text");
  expect((await preview("docs/table.csv")).url).not.toBe(url);
});
