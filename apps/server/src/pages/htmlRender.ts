// The tool, its limits and its wording follow T3 Code's html_render. See NOTICE.md.
import { realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { RunAccess } from "@w-code/agents/access";
import { htmlRenderName, maxHeight, maxTitle, minHeight, type FrameLink } from "@w-code/contracts/frame";
import { imageType } from "@w-code/contracts/project";
import type { FrameStore } from "./frames";
import { inside, replyImage } from "./replyImage";

const maxHtml = 512_000;
const maxPage = 25 * 1024 * 1024;

async function readPage(root: string, path: string, anywhere: boolean) {
  const file = resolve(root, path);
  if (/^[\\/]{2}/.test(file) && !inside(root, file)) throw Error("Network paths are not opened.");
  const found = await realpath(file).catch(() => {
    throw Error(`${path} does not exist. Write the file first, or pass html instead.`);
  });
  if (!anywhere && !inside(root, found))
    throw Error("Only a thread with Full access shows a file outside its project. Pass html instead.");
  if ((await stat(found)).size > maxPage) throw Error("A page can have at most 25 MB.");
  const html = await Bun.file(found).text();
  // A renamed key or .env file does not start like a page.
  if (!/^\s*<(?:!doctype\s+html|html)[\s>]/i.test(html))
    throw Error(`${path} is not a page. It has to start with <!doctype html> or <html>.`);
  return { html, folder: dirname(found) };
}

/** Puts local images into the page, as its frame can read no files and the files can change. */
async function withImages(html: string, folder: string, root: string, anywhere: boolean) {
  const references = [
    /(\bsrc\s*=\s*(["']))([^"'<>${}\r\n]+)(?=\2)/gi,
    /(\burl\(\s*(["']?))([^"'<>${}()\r\n]+)(?=\2\s*\))/gi,
  ];
  const paths = new Set(
    references
      .flatMap((reference) => Array.from(html.matchAll(reference), (match) => match[3]))
      .filter((path) => imageType(path) && !/^(?!file:)(?:[a-z][a-z\d+.-]+:|\/\/|#)/i.test(path)),
  );
  const images = new Map<string, string>();
  const missing: string[] = [];
  for (const path of paths)
    try {
      // A script doubles the backslashes of a Windows path.
      const plain = decodeURIComponent(path.replaceAll("&amp;", "&").replaceAll("\\\\", "\\"));
      const file = /^file:/i.test(path) ? path : resolve(folder, plain);
      images.set(path, await replyImage(root, file, anywhere));
    } catch {
      missing.push(path);
    }
  if (missing.length)
    throw Error(
      `These images could not be read: ${missing.join(", ")}. Use images of up to 10 MB${anywhere ? "" : " in the project"}, or data: addresses.`,
    );
  const page = references.reduce(
    (page, reference) =>
      page.replace(reference, (all, before: string, _, path: string) =>
        images.has(path) ? before + images.get(path) : all,
      ),
    html,
  );
  if (page.length > maxPage) throw Error("With its images the page is larger than 25 MB.");
  return page;
}

/**
 * A tool for the MCP server the host gives to agents. It only shows something in the caller's own
 * thread, so it needs no approval.
 */
export const htmlRender = (frames: FrameStore) =>
  ({
    name: htmlRenderName,
    description: [
      "Show a finished HTML page, such as a chart, diagram, table, collage or mockup, in this conversation above your final reply. Don't announce or restate the page.",
      "Self-contained: inline <style> and <script>. Local images are put into the page. https: addresses load as they are, others do not.",
      "The frame is as wide as a reply (about 400 to 760px) and grows with its page. Use fluid widths, put wide tables in overflow-x:auto boxes and give charts a fixed pixel height. Let the content set the height, without vh units or height:100%.",
      "Leave html, body and the outer element without a background, border, title or side padding. A box with its own background gets 16px padding and var(--radius) corners.",
      "Use the theme's CSS variables, not fixed colors: --background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background (most with a matching -foreground), --chart-1 to --chart-6, --radius, --font-sans, --font-mono.",
    ].join(" "),
    effect: "read",
    fields: {
      html: { type: "string", maxLength: maxHtml, description: "The page. Pass this or path." },
      path: { type: "string", maxLength: 4096, description: "An HTML file with the whole page." },
      title: { type: "string", maxLength: maxTitle },
      height: {
        type: "integer",
        minimum: minHeight,
        maximum: maxHeight,
        description: "The height in pixels until the page has loaded.",
      },
    },
    required: ["title"],
    async run(
      {
        html,
        path,
        title,
        height = 320,
      }: { html?: string; path?: string; title: string; height?: number },
      { thread, root, access }: { thread: string; root: string; access: RunAccess },
    ) {
      if ((html === undefined) === (path === undefined)) throw Error("Pass either html or path.");
      const anywhere = access === "full-access";
      const page =
        path === undefined ? { html: html!, folder: root } : await readPage(root, path, anywhere);
      const id = frames.add(thread, await withImages(page.html, page.folder, root, anywhere));
      return {
        frame: { id, title, height } satisfies FrameLink,
        message:
          "The user sees the page above your reply. Don't describe it. Say only what it does not already say.",
      };
    },
  }) as const;
