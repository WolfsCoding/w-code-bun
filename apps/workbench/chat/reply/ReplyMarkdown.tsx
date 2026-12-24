import { createContext, memo, use, useRef, useState, type ComponentProps } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Parents, RootContent } from "mdast";
import { pullReference } from "../../../../packages/pulls/model";
import { ActionMenu } from "../../ui/popover";
import { usePreferences } from "../../settings/context";
import { isClosed, splitBlocks } from "./blocks";
import { CodeBlock } from "./CodeBlock";
import { useCopy } from "./Copy";
import { fenceTitle, shellCommand } from "./fence";
import { Diagram } from "./Diagram";
import { Formula } from "./Formula";
import { GalleryContext, ImageViewer, ReplyImage, showsImage, type Gallery } from "./images";
import { remarkMath } from "./math";
import { projectPath } from "./paths";
import { tableCsv, tableHtml } from "./table";
import "./reply.css";

export type ReplyActions = {
  root: string;
  open: (path: string, line?: number) => void;
  /** Types a command from a code block into a new terminal. Absent where there is none. */
  runCommand?: (command: string, language: string) => void;
};
const ActionsContext = createContext<ReplyActions>({ root: "", open: () => {} });
/** The Markdown a block was read from. */
const SourceContext = createContext("");

type Tag<Name extends keyof React.JSX.IntrinsicElements> = ComponentProps<Name> & ExtraProps;

/** The Markdown an element was read from. */
function useSource(node: ExtraProps["node"]) {
  const source = use(SourceContext);
  const { start, end } = node?.position ?? {};
  return source.slice(start?.offset, end?.offset);
}

function Pre({ node, children }: Tag<"pre">) {
  const source = useSource(node);
  const { className = "", children: content } = (children as { props: ComponentProps<"code"> }).props;
  const language = /language-(\S+)/.exec(className)?.[1] ?? "";
  const { runCommand } = use(ActionsContext);
  const text = String(content ?? "");
  const closed = isClosed(source, node?.position?.start.column ?? 1);
  if (/^(?:mermaid|math)$/i.test(language) && closed)
    return language === "math" ? <Formula tex={text} display /> : <Diagram source={text} />;
  const [code] = node?.children ?? [];
  const meta = code?.type === "element" ? (code.data as { meta?: string } | undefined)?.meta : undefined;
  const command = runCommand && closed ? shellCommand(language, text) : undefined;
  return (
    <CodeBlock
      language={language}
      title={fenceTitle(meta)}
      text={text}
      run={command ? () => runCommand!(command, language) : undefined}
    />
  );
}

function Code({ node, className, children }: Tag<"code">) {
  const source = useSource(node);
  if (!className?.includes("math-inline")) return <code>{children}</code>;
  return <Formula tex={String(children)} display={/^(?:\$\$|\\\[)/.test(source)} />;
}

function Table({ node, children }: Tag<"table">) {
  const source = useSource(node);
  const table = useRef<HTMLTableElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [menu, open] = useState(false);
  const { state, copy, icon } = useCopy();
  const write = (text: string, html?: string) =>
    copy(() =>
      navigator.clipboard.write([
        new ClipboardItem({ "text/plain": text, ...(html ? { "text/html": html } : {}) }),
      ]),
    );
  return (
    <div className="chat-table">
      <div className="scroll">
        <table ref={table}>{children}</table>
      </div>
      <button
        ref={button}
        data-tip
        aria-label={state || "Copy table"}
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => open(!menu)}
      >
        {icon}
      </button>
      {menu && (
        <ActionMenu
          anchor={button.current!}
          align="end"
          label="Copy table"
          onClose={() => open(false)}
          items={[
            ["Copy as Markdown", () => void write(source)],
            ["Copy as CSV", () => void write(tableCsv(table.current!))],
            [
              "Copy as HTML",
              () => {
                const html = tableHtml(table.current!);
                void write(html, html);
              },
            ],
          ]}
        />
      )}
    </div>
  );
}

/** An image in a link stays part of the link. */
function Link(props: Tag<"a">) {
  return (
    <GalleryContext value={null}>
      <LinkTarget {...props} />
    </GalleryContext>
  );
}

function LinkTarget({ children, href = "", id }: Tag<"a">) {
  const { root, open } = use(ActionsContext);
  const { openPullsInApp } = usePreferences();
  if (/^https?:\/\//i.test(href)) {
    const pull = openPullsInApp && pullReference(href);
    return (
      <a
        target="_blank"
        rel="noopener noreferrer"
        href={href}
        onClick={(e) => {
          if (!pull || e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("wcb:open-pulls", { detail: pull }));
        }}
      >
        {children}
      </a>
    );
  }
  // Every reply numbers its footnotes from one, so the target is the one in this reply.
  if (href.startsWith("#user-content-fn"))
    return (
      <button
        id={id}
        className="chat-link"
        onClick={(e) =>
          e.currentTarget
            .closest(".chat-markdown")
            ?.querySelector("#" + CSS.escape(href.slice(1)))
            ?.scrollIntoView({ block: "center" })
        }
      >
        {children}
      </button>
    );
  let raw;
  try {
    raw = decodeURIComponent(href);
  } catch {
    return <span>{children}</span>;
  }
  const suffix = raw.match(/:(\d+)(?::\d+)?$/);
  const path = projectPath(suffix ? raw.slice(0, -suffix[0].length) : raw, root);
  return path ? (
    <button className="chat-link" onClick={() => open(path, suffix ? Number(suffix[1]) : undefined)}>
      {children}
    </button>
  ) : (
    <span>{children}</span>
  );
}

const components: Components = {
  pre: Pre,
  code: Code,
  table: Table,
  a: Link,
  img: ({ src = "", alt = "" }) =>
    showsImage(src) ? (
      <ReplyImage key={src} src={src} alt={alt} />
    ) : (
      <Link href={src}>{alt || src}</Link>
    ),
};

/** Agents break lines in table cells with `<br>`. All other HTML stays out. */
function remarkBreaks() {
  return function breaks(parent: Parents) {
    parent.children = parent.children.map((node) => {
      if (node.type === "html" && /^<br\s*\/?>$/i.test(node.value)) return { type: "break" };
      if ("children" in node) breaks(node);
      return node;
    }) as RootContent[] as typeof parent.children;
  };
}
const plugins = [remarkGfm, remarkMath, remarkBreaks];

// react-markdown drops drive paths as unknown protocols. Link and Image take addresses they know only.
const keepUrl = (url: string) => url;

const Block = memo(function Block({ source }: { source: string }) {
  return (
    <SourceContext value={source}>
      <Markdown skipHtml remarkPlugins={plugins} urlTransform={keepUrl} components={components}>
        {source}
      </Markdown>
    </SourceContext>
  );
});

/** An agent's text. It is untrusted: nothing in it runs, and links open only when clicked. */
export function ReplyMarkdown({
  text,
  actions,
  className,
}: {
  text: string;
  actions: ReplyActions;
  className: string;
}) {
  const [gallery, setGallery] = useState<Gallery | null>(null);
  return (
    <>
      <div className={className + " chat-markdown"}>
        <ActionsContext value={actions}>
          <GalleryContext value={setGallery}>
            {splitBlocks(text).map((source, index) => (
              <Block key={index} source={source} />
            ))}
          </GalleryContext>
        </ActionsContext>
      </div>
      {gallery && <ImageViewer {...gallery} close={() => setGallery(null)} />}
    </>
  );
}
