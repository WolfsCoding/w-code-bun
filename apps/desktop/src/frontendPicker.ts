import paths from "@w-code/icons/paths";
import type { runningDevServers } from "./devServer";

type Servers = Awaited<ReturnType<typeof runningDevServers>>;
export type PickerActions = {
  /** The remembered address or folder. */
  saved?: string;
  servers: () => Promise<Servers>;
  browse: () => Promise<string | undefined>;
  /** Shows the frontend. False keeps the picker open. Throws a message for the user. */
  use: (source: string) => Promise<boolean>;
  /** Makes the window this many pixels taller, or shorter when negative. */
  grow: (by: number) => void;
  close: () => void;
};

const escape = Bun.escapeHTML;
const styles = `
:root {
  color-scheme: light dark;
  font: 13px/1.45 "Segoe UI", system-ui, sans-serif;
  --mono: Consolas, ui-monospace, monospace;
  --text: light-dark(#18181b, #f5f5f5);
  --muted: light-dark(#62626b, #a3a3a3);
  --border: light-dark(#d4d4d8, #393939);
  --accent: light-dark(oklch(0.488 0.217 264), oklch(0.571 0.21 264));
  --warning: light-dark(#92400e, #fbbf24);
}
* { box-sizing: border-box; }
html { scrollbar-width: none; }
body, h1, p { margin: 0; }
body { color: var(--text); background: light-dark(#fdfdfd, #101010); }
h1 { font-size: 18px; font-weight: 600; }
form { display: grid; gap: 16px; padding: 18px 20px; }
header p { margin-top: 3px; color: var(--muted); }
.field, .source, footer { display: flex; align-items: center; gap: 8px; }
.field { justify-content: space-between; margin-bottom: 7px; }
label, strong { font-weight: 600; }
code { color: var(--muted); font: 12px var(--mono); white-space: nowrap; }
input, button {
  height: 34px; border: 1px solid var(--border); border-radius: 8px;
  background: light-dark(white, #1c1c1c); color: inherit; font: inherit;
  box-shadow: 0 1px 2px #0000000a;
}
input { flex: 1; min-width: 0; padding: 0 10px; font-family: var(--mono); }
input[aria-invalid="true"] { --accent: light-dark(#dc2626, #f87171); border-color: var(--accent); }
input::placeholder { color: var(--muted); }
input:focus { outline: none; border-color: var(--accent); box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent); }
button { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 0 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
button:hover { background: light-dark(#f4f4f5, #292929); }
button:active { box-shadow: inset 0 1px 3px #0002; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.primary { background: var(--accent); color: white; border-color: transparent; }
.primary:hover { background: color-mix(in srgb, var(--accent) 90%, white); }
svg { width: 16px; height: 16px; fill: currentColor; }
button svg { color: var(--muted); }
.error { margin-top: 6px; color: light-dark(#b91c1c, #fca5a5); }
.servers { display: grid; gap: 6px; margin-top: 8px; }
.servers button { justify-content: space-between; min-width: 0; font-family: var(--mono); font-weight: 400; }
.servers button[aria-pressed="true"] { border-color: var(--accent); }
.servers code { overflow: hidden; text-overflow: ellipsis; direction: rtl; }
aside {
  display: grid; grid-template-columns: auto 1fr; gap: 10px; padding: 12px 14px;
  border: 1px solid #f59e0b45; border-radius: 12px;
  background: light-dark(#f59e0b0f, #f59e0b17); color: var(--warning);
}
aside svg { margin-top: 1px; }
aside p { margin-top: 4px; color: light-dark(#75451a, #e6bf80); }
footer { justify-content: end; }
`;

function pickerHtml(source: string, servers: Servers, error?: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Custom frontend</title>
<style>${styles}</style></head><body>
<form method="post" action="use">
<header>
<h1>Custom frontend</h1>
<p>W Code Bun will load this frontend at startup. Switch back anytime from View.</p>
</header>
<div>
<div class="field"><label for="source">Development server URL or build folder</label><code>bun run dev:web</code></div>
<div class="source">
<input id="source" name="source" aria-invalid="${!!error}" ${error ? 'aria-describedby="error"' : ""} required autofocus autocomplete="off" spellcheck="false" placeholder="http://127.0.0.1:5873" value="${escape(source)}">
<button formaction="browse" formnovalidate>
<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths["folder-open"]}"/></svg>
Browse…</button>
</div>
${error ? `<p class="error" id="error" role="alert">${escape(error)}</p>` : ""}
${
  servers.length
    ? `<div class="servers" role="group" aria-label="Running development servers">${servers
        .map(
          ({ server, root }) =>
            `<button formaction="select" formnovalidate name="server" value="${escape(server)}" aria-pressed="${server === source}">${escape(server)}<code title="${escape(root)}"><bdi>${escape(root)}</bdi></code></button>`,
        )
        .join("")}</div>`
    : ""
}
</div>
<aside>
<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths["alert-triangle"]}"/></svg>
<div>
<strong>Only use code you trust.</strong>
<p>This frontend and future edits can use all your projects and threads and run commands with your permissions.</p>
</div>
</aside>
<footer>
<button id="cancel" formaction="cancel" formnovalidate>Cancel</button>
<button class="primary" id="use">Trust and Use</button>
</footer></form>
<script>
const by = Math.ceil((document.forms[0].getBoundingClientRect().height - innerHeight) * devicePixelRatio);
if (by) fetch("grow", { method: "POST", body: new URLSearchParams({ by }) });
addEventListener("keydown", (event) => {
  if (event.key === "Escape") document.getElementById("cancel").click();
  // The first button of a form answers Enter, and that is Browse.
  if (event.key === "Enter" && event.target.id === "source") {
    event.preventDefault();
    document.getElementById("use").click();
  }
});
</script></body></html>`;
}

/** Adapted from DesktopFrontendPicker in T3 Code. Serves the page of the picker's window. */
export function servePicker(actions: PickerActions) {
  const secret = "/" + crypto.randomUUID() + "/";
  let busy = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const { pathname } = new URL(req.url);
      if (req.headers.get("host") !== "127.0.0.1:" + server.port || !pathname.startsWith(secret))
        return new Response(null, { status: 404 });
      // A native dialog can stay open for as long as the user likes.
      server.timeout(req, 0);
      const page = async (source: string, error?: string) =>
        new Response(pickerHtml(source, await actions.servers(), error), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
          },
        });
      if (req.method !== "POST") {
        const running = actions.saved === undefined ? (await actions.servers())[0]?.server : undefined;
        return page(actions.saved ?? running ?? "");
      }
      if (pathname === secret + "grow") {
        const by = Number((await req.formData()).get("by"));
        if (Number.isInteger(by)) actions.grow(by);
        return new Response(null, { status: 204 });
      }
      if (busy) return new Response(null, { status: 204 });
      busy = true;
      try {
        const form = await req.formData();
        const source = String(form.get("source") ?? "").trim();
        switch (pathname.slice(secret.length)) {
          case "browse":
            return await page((await actions.browse()) ?? source);
          case "select":
            return await page(String(form.get("server") ?? source));
          case "use":
            try {
              if (!(await actions.use(source))) return await page(source);
            } catch (error) {
              return await page(source, error instanceof Error ? error.message : String(error));
            }
        }
        actions.close();
        return new Response(null, { status: 204 });
      } finally {
        busy = false;
      }
    },
  });
  return { url: server.url.origin + secret, stop: () => void server.stop(true) };
}
