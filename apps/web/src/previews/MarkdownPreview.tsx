import { createContext, memo, use, useDeferredValue, useState, type ComponentProps } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import { Formula } from "../chat/reply/Formula";
import { remarkMath } from "../chat/reply/math";
import { usePreferences } from "../settings/context";
import remarkGfm from "remark-gfm";
import { Code } from "@w-code/editor/language/widgets";
import { Checkbox } from "../ui/Checkbox";
import { firstPart, frontMatter, resolveLink, siblingUrl, slug } from "./links";

/** Longer files take seconds to lay out, so the rest waits for a click. */
const limit = 150_000;
/** Keeps anchors named by a file apart from the ids of the workbench. Footnotes have it already. */
const prefix = "user-content-";

export type Place = {
  path: string;
  /** The address of the file, once the host gave one. Images next to it load from there. */
  url?: string;
  open: (path: string, line?: number) => void;
};
export const PlaceContext = createContext<Place>({ path: "", open: () => {} });

const aliases: Record<string, string> = {
  bash: "sh",
  javascript: "js",
  python: "py",
  ruby: "rb",
  rust: "rs",
  shell: "sh",
  typescript: "ts",
  yml: "yaml",
};
export function CodeBlock({ text, language = "txt" }: { text: string; language?: string }) {
  const name = language.toLowerCase();
  return (
    // The first class brings the editor's colors.
    <div className="patch-code preview-code">
      <Code text={text} path={"code." + (aliases[name] ?? name)} />
    </div>
  );
}

function Pre({ children }: ComponentProps<"pre">) {
  const { className, children: code } = (children as { props: ComponentProps<"code"> }).props;
  const text = String(code ?? "").replace(/\n$/, "");
  const language = /language-([\w+-]+)/.exec(className ?? "")?.[1];
  if (usePreferences().mathRenderingEnabled && language?.toLowerCase() === "math")
    return <Formula tex={text} display />;
  return <CodeBlock text={text} language={language} />;
}
function Link({ href = "", children, id }: ComponentProps<"a">) {
  const { path, open } = use(PlaceContext);
  if (/^(?:https?:|mailto:)/i.test(href))
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  if (!href) return <span>{children}</span>;
  const local = href.startsWith("#") ? undefined : resolveLink(path, href);
  if (!local && !href.startsWith("#")) return <span>{children}</span>;
  return (
    <a
      id={id}
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (local) return open(local.path, local.line);
        let anchor = href.slice(1);
        try {
          anchor = decodeURIComponent(anchor);
        } catch {
          // Look for it as it is written.
        }
        const id = anchor.startsWith(prefix) ? anchor : prefix + anchor;
        const page = e.currentTarget.closest(".preview-markdown")!;
        [...page.querySelectorAll("[id]")].find((el) => el.id === id)?.scrollIntoView();
      }}
    >
      {children}
    </a>
  );
}
function Image({ src, alt = "" }: ComponentProps<"img">) {
  const { path, url } = use(PlaceContext);
  if (typeof src !== "string" || !src) return <span>{alt}</span>;
  if (/^data:image\//i.test(src)) return <img src={src} alt={alt} />;
  const local = resolveLink(path, src);
  // Loading a picture from the web would tell its server that the file was opened.
  if (!local)
    return (
      <a href={src} target="_blank" rel="noopener noreferrer">
        {alt || src}
      </a>
    );
  return url ? <img src={siblingUrl(url, local.path)} alt={alt} loading="lazy" /> : null;
}
const MarkdownSource = createContext("");
const components: Components = {
  code: ({ className, children, node }) => {
    const text = use(MarkdownSource);
    if (!className?.includes("math-inline")) return <code className={className}>{children}</code>;
    const start = node?.position?.start.offset ?? 0;
    return (
      <Formula
        tex={String(children)}
        display={text.startsWith("$", start) || text.startsWith("\\[", start)}
      />
    );
  },
  pre: Pre,
  a: Link,
  img: Image,
  input: ({ checked }) => <Checkbox size="sm" checked={!!checked} disabled />,
};

type Node = NonNullable<ExtraProps["node"]>;
/** Gives headings the anchors that links in the file use. */
function headingAnchors() {
  return (tree: { children: Node["children"] }) => {
    const seen = new Map<string, number>();
    const textOf = (node: Node["children"][number]): string =>
      node.type === "text" ? node.value : "children" in node ? node.children.map(textOf).join("") : "";
    function visit(node: { children: Node["children"] }) {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (/^h[1-6]$/.test(child.tagName)) child.properties.id ??= prefix + slug(textOf(child), seen);
        else visit(child);
      }
    }
    visit(tree);
  };
}
const remarkPlugins = [remarkGfm];
const rehypePlugins = [headingAnchors];

/** Markdown from a file. It is untrusted: its HTML is left out and links open only when clicked. */
export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  return (
    <MarkdownSource value={text}>
      <Markdown
        skipHtml
        remarkPlugins={usePreferences().mathRenderingEnabled ? [remarkGfm, remarkMath] : remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
        urlTransform={(url, key) =>
          /^(?:https?:|mailto:|#)/i.test(url) || (key === "src" && /^data:image\//i.test(url))
            ? url
            : resolveLink("", url)
              ? url
              : ""
        }
      >
        {text}
      </Markdown>
    </MarkdownSource>
  );
});

export function MarkdownPreview({ text, path, url, open }: Place & { text: string }) {
  const [whole, showWhole] = useState(false);
  // Typing in the source next to it stays quick while this follows.
  const latest = useDeferredValue(text);
  const { data, body } = frontMatter(latest);
  const shown = whole ? body : firstPart(body, limit);
  return (
    <div className="preview-scroll" tabIndex={0} role="region" aria-label="Markdown preview">
      <PlaceContext value={{ path, url, open }}>
        <article className="preview-markdown">
          {data && <CodeBlock text={data} language="yaml" />}
          <MarkdownText text={shown} />
          {shown.length < body.length && (
            <button onClick={() => showWhole(true)}>Show the rest of this long file</button>
          )}
        </article>
      </PlaceContext>
    </div>
  );
}
