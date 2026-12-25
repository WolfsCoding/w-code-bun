// What a server says about its apps, and what an app may load. Adapted from T3 Code. See NOTICE.md.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const uiOf = (meta: unknown) => (isRecord(meta) && isRecord(meta.ui) ? meta.ui : {});

export const appMime = "text/html;profile=mcp-app";
const maxHtml = 5 * 1024 * 1024;

/** The page a tool shows its results in. The flat key is the older form. */
export function appUri(meta: unknown) {
  const uri = uiOf(meta).resourceUri ?? (isRecord(meta) ? meta["ui/resourceUri"] : undefined);
  return typeof uri === "string" && uri.length <= 2048 && uri.startsWith("ui://") ? uri : undefined;
}
export function callableByApp(meta: unknown) {
  const { visibility } = uiOf(meta);
  return !Array.isArray(visibility) || visibility.includes("app");
}
/** Claude replaces every other character in a tool's name. */
export const claudeName = (tool: string) => tool.replace(/[^\w-]/g, "_");

/** The page among a resource's contents, and the domains and looks it asks for. */
export function appPage(contents: unknown, uri: string) {
  for (const content of Array.isArray(contents) ? contents : []) {
    if (!isRecord(content) || (content.uri ?? uri) !== uri) continue;
    if (String(content.mimeType).replace(/\s/g, "").toLowerCase() !== appMime) continue;
    const { text, blob } = content;
    const html = typeof blob === "string" ? Buffer.from(blob, "base64").toString() : text;
    if (typeof html !== "string" || !html.trim() || html.length > maxHtml) continue;
    const { csp, prefersBorder } = uiOf(content._meta);
    return { html, csp, border: prefersBorder === true };
  }
}

const domain = /^(?:https?|wss?):\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i;
/** An app loads only from the domains its server named, and never from `host`, this app's own. */
export function appPolicy(csp: unknown, host?: string) {
  const from = (key: string) => {
    const list = isRecord(csp) ? csp[key] : undefined;
    return (Array.isArray(list) ? list : [])
      .filter(
        (item): item is string =>
          typeof item === "string" &&
          item.length <= 256 &&
          domain.test(item) &&
          // A browser reads 2130706433 as 127.0.0.1 too.
          URL.parse(item.replace("*.", ""))?.host !== host,
      )
      .slice(0, 32)
      .join(" ");
  };
  const resources = from("resourceDomains");
  return [
    "sandbox allow-scripts allow-forms",
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`,
    `style-src 'unsafe-inline' ${resources}`,
    `img-src data: blob: ${resources}`,
    `font-src data: ${resources}`,
    `media-src data: blob: ${resources}`,
    `connect-src ${from("connectDomains") || "'none'"}`,
    `frame-src blob: ${from("frameDomains")}`,
    `base-uri ${from("baseUriDomains") || "'none'"}`,
    "form-action 'none'",
  ];
}
