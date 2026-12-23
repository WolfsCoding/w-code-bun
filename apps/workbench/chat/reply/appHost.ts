// The host's side of MCP Apps, protocol 2026-01-26. Adapted from T3 Code. See NOTICE.md.
import {
  contextChanged,
  openLink,
  sizeChanged,
  type AppView,
  type FrameTheme,
} from "../../../../packages/protocol/frame";

type Params = Record<string, unknown>;
export type DisplayMode = "inline" | "fullscreen";
export type AppActions = {
  context: () => object;
  open: () => Promise<AppView>;
  callTool: (name: string, input: object) => Promise<object>;
  readResource: (uri: string) => Promise<object>;
  /** The rest throws when the reader did not just use the app. */
  openLink: (url: string) => void;
  message: (text: string) => Promise<void>;
  display: (mode: DisplayMode) => DisplayMode;
  resize: (height: number) => void;
};

const version = "2026-01-26";
const maxPending = 16;
const maxParams = 256 * 1024;
const isRecord = (value: unknown): value is Params =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Answers the messages of one app, which is untrusted. */
export function appHost(post: (message: object) => void, actions: AppActions) {
  let pending = 0;
  let shown = false;
  const notify = (method: string, params: object) => post({ jsonrpc: "2.0", method, params });

  async function answer(method: string, params: Params): Promise<object> {
    if (JSON.stringify(params).length > maxParams) throw Error("This request is too large.");
    switch (method) {
      case "ui/initialize":
        // The page can load again and then needs everything again.
        shown = false;
        return {
          protocolVersion: version,
          hostInfo: { name: "w-code-bun", version: "1.0.0" },
          hostCapabilities: {
            openLinks: {},
            serverTools: {},
            serverResources: {},
            message: { text: {} },
          },
          hostContext: actions.context(),
        };
      case "ping":
        return {};
      case "tools/call": {
        const { name, arguments: input = {} } = params;
        if (typeof name !== "string" || !isRecord(input)) throw Error("Name a tool and its arguments.");
        return actions.callTool(name, input);
      }
      case "resources/read":
        if (typeof params.uri !== "string") throw Error("Name a resource.");
        return actions.readResource(params.uri);
      case openLink:
        if (typeof params.url !== "string" || !/^https?:\/\//i.test(params.url))
          throw Error("Only web links open.");
        actions.openLink(params.url);
        return {};
      case "ui/message": {
        const blocks = Array.isArray(params.content) ? params.content : [params.content];
        const text = blocks
          .flatMap((block) => (isRecord(block) && typeof block.text === "string" ? block.text : []))
          .join("\n\n")
          .trim();
        if (!text) throw Error("Only text can be sent.");
        await actions.message(text);
        return {};
      }
      case "ui/request-display-mode":
        return { mode: actions.display(params.mode === "fullscreen" ? "fullscreen" : "inline") };
      default:
        throw Error("Not supported");
    }
  }
  return {
    contextChanged: () => notify(contextChanged, actions.context()),
    receive(data: unknown) {
      if (!isRecord(data) || typeof data.method !== "string") return;
      const { id, method } = data;
      const params = isRecord(data.params) ? data.params : {};
      if (typeof id === "string" || typeof id === "number") {
        const respond = (reply: object) => post({ jsonrpc: "2.0", id, ...reply });
        const fail = (error: unknown) =>
          respond({
            error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
          });
        if (pending >= maxPending) return fail("Too many requests at once.");
        pending++;
        void answer(method, params)
          .then((result) => respond({ result }), fail)
          .finally(() => pending--);
      } else if (method === "ui/notifications/initialized" && !shown) {
        shown = true;
        actions.open().then(
          ({ input, result }) => {
            notify("ui/notifications/tool-input", { arguments: input });
            notify("ui/notifications/tool-result", result);
          },
          () => {},
        );
      } else if (method === sizeChanged && Number.isFinite(params.height))
        actions.resize(Number(params.height));
    },
  };
}

/** The names MCP Apps gives a host's colors and fonts. */
export function appVariables({ variables }: FrameTheme) {
  const names: Record<string, string> = {
    "--color-background-primary": "--background",
    "--color-background-secondary": "--card",
    "--color-background-tertiary": "--secondary",
    "--color-background-inverse": "--foreground",
    "--color-text-primary": "--foreground",
    "--color-text-secondary": "--muted-foreground",
    "--color-text-tertiary": "--muted-foreground",
    "--color-text-inverse": "--background",
    "--color-text-info": "--info-foreground",
    "--color-text-danger": "--destructive-foreground",
    "--color-text-success": "--success-foreground",
    "--color-text-warning": "--warning-foreground",
    "--color-border-primary": "--border",
    "--color-border-secondary": "--input",
    "--color-border-danger": "--destructive",
    "--color-ring-primary": "--ring",
    "--font-sans": "--font-sans",
    "--font-mono": "--font-mono",
    "--border-radius-md": "--radius",
  };
  return Object.fromEntries(Object.entries(names).map(([name, own]) => [name, variables[own]]));
}
