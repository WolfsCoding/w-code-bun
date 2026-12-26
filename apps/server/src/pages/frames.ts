import type { Database } from "bun:sqlite";
import { appPolicy } from "@w-code/mcp/app";
import {
  contextChanged,
  escaped,
  openLink,
  sizeChanged,
  type FrameTheme,
} from "@w-code/contracts/frame";

const names = { contextChanged, escaped, openLink, sizeChanged };
type Names = Record<keyof typeof names, string>;
/** Runs in the frame ahead of its page. It is sent as text, so it can use nothing outside itself. */
function bridge(names: Names) {
  const sheet = document.getElementById("w-code-theme")!;
  const tell = (method: string, params: object, id?: string) =>
    parent.postMessage({ jsonrpc: "2.0", method, params, ...(id ? { id } : {}) }, "*");
  function paint({ scheme, variables }: FrameTheme) {
    const lines = Object.entries(variables).map(([name, value]) => `${name}:${value};`);
    sheet.textContent = `:root{color-scheme:${scheme};${lines.join("")}}`;
  }
  // In the address, so that the first paint has the right colors.
  if (location.hash.startsWith("#theme=")) {
    paint(JSON.parse(decodeURIComponent(location.hash.slice(7))));
    history.replaceState(null, "", location.pathname);
  }
  addEventListener("message", ({ source, data }) => {
    if (source === parent && data?.method === names.contextChanged)
      paint({ scheme: data.params.theme, variables: data.params.styles.variables });
  });

  let height = 0;
  function measure() {
    const { scrollHeight, clientHeight } = document.documentElement;
    const now = Math.ceil(
      scrollHeight > clientHeight
        ? scrollHeight
        : document.documentElement.getBoundingClientRect().height,
    );
    if (now === height) return;
    height = now;
    tell(names.sizeChanged, { height });
  }
  const observer = new ResizeObserver(measure);
  observer.observe(document.documentElement);
  document.addEventListener("DOMContentLoaded", () => {
    observer.observe(document.body);
    measure();
  });
  addEventListener("load", measure);

  let links = 0;
  document.addEventListener(
    "click",
    (event) => {
      const link = event
        .composedPath()
        .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement && !!node.href);
      if (!link || !/^https?:/.test(link.href)) return;
      if (link.href.split("#")[0] === location.href.split("#")[0]) return;
      event.preventDefault();
      tell(names.openLink, { url: link.href }, "link-" + ++links);
    },
    true,
  );
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) tell(names.escaped, {});
  });
  // Scrolling to an element also scrolls the conversation around the frame.
  const { scrollIntoView } = Element.prototype;
  Element.prototype.scrollIntoView = function (options) {
    if (navigator.userActivation.isActive) scrollIntoView.call(this, options);
  };
}

const base = `html{box-sizing:border-box;padding:8px;background:var(--background);color:var(--foreground);font:14px/1.5 var(--font-sans);scrollbar-width:none}
body{margin:0}
code,kbd,pre,samp{font-family:var(--font-mono)}
:focus-visible{outline:2px solid var(--ring);outline-offset:-2px}`;
// The parser takes a doctype, html or head tag that follows as a part of this document.
const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style id="w-code-theme"></style><style>${base}</style><script>(${bridge})(${JSON.stringify(names)})</script>`;

/** Runs ahead of an app, which speaks to the workbench itself. */
function appBridge(names: Names) {
  const meta = document.createElement("meta");
  meta.name = "color-scheme";
  const paint = (scheme: unknown) => {
    if (scheme === "light" || scheme === "dark") meta.content = scheme;
  };
  paint(location.hash.slice("#theme=".length));
  document.head.append(meta);
  addEventListener("message", ({ source, data }) => {
    if (source === parent && data?.method === names.contextChanged) paint(data.params.theme);
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented)
      parent.postMessage({ jsonrpc: "2.0", method: names.escaped, params: {} }, "*");
  });
}
const appHead = `<!doctype html><meta charset="utf-8"><script>(${appBridge})(${JSON.stringify(names)})</script>`;

const remote = "https:";
const policy = [
  // An origin of its own, also when the address is opened outside a frame.
  "sandbox allow-scripts allow-forms",
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${remote}`,
  `style-src 'unsafe-inline' ${remote}`,
  `img-src data: blob: ${remote}`,
  `media-src data: blob: ${remote}`,
  `font-src data: ${remote}`,
  `connect-src data: blob: ${remote}`,
  "worker-src blob:",
  "form-action 'none'",
  "base-uri 'none'",
];

export const framePath = "/frame/";

/**
 * Pages agents show in a thread, and the apps of MCP servers. They are untrusted. A page is a
 * document of its own, as `srcdoc` would take over the workbench's policy, and its address is a
 * random name only the thread holds.
 */
export function frameStore(db: Database) {
  db.run(
    "CREATE TABLE IF NOT EXISTS frames(id TEXT PRIMARY KEY, thread TEXT NOT NULL, html TEXT NOT NULL, app TEXT)",
  );
  const insert = db.query("INSERT INTO frames VALUES (?,?,?,?)");
  const find = db.query<{ html: string; app: string | null }, [string]>(
    "SELECT html,app FROM frames WHERE id=?",
  );
  const ofThread = db.query<{ id: string }, [string]>("SELECT id FROM frames WHERE thread=?");
  const drop = db.query("DELETE FROM frames WHERE id=?");
  return {
    /** `app` is what an app is about, as JSON. A `csp` in it names the domains the app may use. */
    add(thread: string, html: string, app?: string) {
      const id = crypto.randomUUID();
      insert.run(id, thread, html, app ?? null);
      return id;
    },
    app<App>(id: string) {
      const app = find.get(id)?.app;
      return app ? (JSON.parse(app) as App) : undefined;
    },
    serve(id: string, origin: string) {
      const frame = find.get(id);
      if (!frame) return new Response(null, { status: 404 });
      const rules = frame.app ? appPolicy(JSON.parse(frame.app).csp, URL.parse(origin)?.host) : policy;
      return new Response((frame.app ? appHead : head) + frame.html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": [...rules, "frame-ancestors " + origin].join("; "),
        },
      });
    },
    /** Deletes a thread's pages, except those a fork in `others` still shows. */
    forget(thread: string, others: unknown) {
      const frames = ofThread.all(thread);
      if (!frames.length) return;
      const kept = JSON.stringify(others);
      for (const { id } of frames) if (!kept.includes(id)) drop.run(id);
    },
  };
}
export type FrameStore = ReturnType<typeof frameStore>;
