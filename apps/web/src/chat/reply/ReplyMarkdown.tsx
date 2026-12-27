import { createContext, memo, use, useRef, useState, type ComponentProps } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Parents, RootContent } from "mdast";
import { ChevronRight, FileCode } from "@w-code/icons";
import { findMentions } from "@w-code/contracts/mentions";
import { usePullLink } from "../../pulls/usePullLink";
import { Checkbox } from "../../ui/Checkbox";
import { ActionMenu } from "../../ui/popover";
import { nameOf } from "../../app/state";
import { usePreferences } from "../../settings/context";
import { isClosed, splitBlocks } from "./blocks";
import { CodeBlock } from "./CodeBlock";
import { useCopy } from "./Copy";
import { fenceTitle, shellCommand } from "./fence";
import { remarkDetails } from "./details";
import { Diagram } from "./Diagram";
import { Formula } from "./Formula";
import { GalleryContext, ImageViewer, ReplyImage, showsImage, type Gallery } from "./images";
import { remarkMath } from "./math";
import { MentionText } from "../MentionText";
import { mediaKind, ReplyMedia } from "./media";
import { FileButton, FileLinks, type FileActions } from "./FileLinks";
import { fileLink, webAddress } from "./paths";
import { tableCsv, tableHtml } from "./table";
import { remarkWritten } from "./written";
import "./reply.css";

export type ReplyActions = FileActions & {
  root: string;
  openTabs?: readonly string[];
  /** Types a command from a code block into a new terminal. Absent where there is none. */
  runCommand?: (command: string, language: string) => void;
};
const ActionsContext = createContext<ReplyActions>({ root: "", open: () => {} });
/** The Markdown a block was read from. */
export const SourceContext = createContext("");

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
  const renderMath = usePreferences().mathRenderingEnabled && !use(WrittenContext);
  if (closed && language.toLowerCase() === "mermaid") return <Diagram source={text} />;
  if (closed && renderMath && language.toLowerCase() === "math") return <Formula tex={text} display />;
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
  const { openTabs } = use(ActionsContext);
  const insideLink = !use(GalleryContext);
  // Only link exact matches to open files. Other code may be a command or a sample path.
  if (!insideLink && !className && typeof children === "string" && openTabs?.includes(children))
    return (
      <FileButton file={{ named: children, path: children }}>
        <code className="chat-file-ref">
          <FileCode />
          {children}
        </code>
      </FileButton>
    );
  // A double-click would stop at the first dot or dash of a name or a path.
  if (!className?.includes("math-inline"))
    return (
      <code onDoubleClick={(e) => getSelection()?.selectAllChildren(e.currentTarget)}>{children}</code>
    );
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
  const { root } = use(ActionsContext);
  const openPull = usePullLink();
  if (/^https?:\/\//i.test(href)) {
    return (
      <a target="_blank" rel="noopener noreferrer" href={webAddress(href)} onClick={openPull}>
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
  const file = fileLink(href, root);
  return file ? <FileButton file={file}>{children}</FileButton> : <span>{children}</span>;
}

/** An image, or the sound or video that the same syntax can name. */
function Media({ src = "", alt = "" }: Tag<"img">) {
  const { root } = use(ActionsContext);
  const linked = !use(GalleryContext);
  const kind = mediaKind(src);
  if (!kind && showsImage(src)) return <ReplyImage key={src} src={src} alt={alt} />;
  if (kind && linked) return alt || src;
  const remote = /^https?:\/\//i.test(src);
  const file = remote ? undefined : fileLink(src.replace(/#.*$/, ""), root);
  const name = alt || (kind && nameOf(file?.named.replaceAll("\\", "/") ?? src)) || src;
  const link = <Link href={file ? src.replace(/#.*$/, "") : src}>{name}</Link>;
  if (!kind || !(remote || file)) return link;
  return (
    <ReplyMedia key={src} kind={kind} src={src} named={file?.named} name={name}>
      {link}
    </ReplyMedia>
  );
}

export const components: Components = {
  pre: Pre,
  code: Code,
  table: Table,
  a: Link,
  img: Media,
  details: ({ open, children }) => (
    <details className="chat-details" open={open}>
      {children}
    </details>
  ),
  input: ({ checked }) => <Checkbox size="sm" checked={!!checked} disabled />,
  summary: ({ children }) => (
    <summary>
      <ChevronRight />
      <span>{children}</span>
    </summary>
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
export const plugins = [remarkGfm, remarkMath, remarkDetails, remarkBreaks];
const plainPlugins = plugins.filter((plugin) => plugin !== remarkMath);
const writtenPlugins = [remarkGfm, remarkWritten];
const WrittenContext = createContext(false);

/** Mentions are links in the text of a sent message. */
function WrittenLink(props: Tag<"a">) {
  const source = useSource(props.node);
  return findMentions(source).length ? <MentionText text={source} /> : <Link {...props} />;
}
const writtenComponents: Components = { ...components, a: WrittenLink };

// react-markdown drops drive paths as unknown protocols. Link and Image take addresses they know only.
const keepUrl = (url: string) => url;

const Block = memo(function Block({ source, written }: { source: string; written?: boolean }) {
  const { mathRenderingEnabled } = usePreferences();
  return (
    <WrittenContext value={!!written}>
      <SourceContext value={source}>
        <Markdown
          skipHtml
          remarkPlugins={written ? writtenPlugins : mathRenderingEnabled ? plugins : plainPlugins}
          urlTransform={keepUrl}
          components={written ? writtenComponents : components}
        >
          {source}
        </Markdown>
      </SourceContext>
    </WrittenContext>
  );
});

/**
 * An agent's text, or what the user wrote. It is untrusted: nothing in it runs, and links open only
 * when clicked.
 */
export function ReplyMarkdown({
  text,
  actions,
  className = "",
  written,
  arriving,
}: {
  text: string;
  actions: ReplyActions;
  className?: string;
  written?: boolean;
  /** Fades in each block that is added. */
  arriving?: boolean;
}) {
  const [gallery, setGallery] = useState<Gallery | null>(null);
  return (
    <FileLinks actions={actions}>
      <div className={className + " chat-markdown"} data-arriving={arriving || undefined}>
        <ActionsContext value={actions}>
          <GalleryContext value={setGallery}>
            {splitBlocks(text).map((source, index) => (
              <Block key={index} {...{ source, written }} />
            ))}
          </GalleryContext>
        </ActionsContext>
      </div>
      {gallery && <ImageViewer {...gallery} close={() => setGallery(null)} />}
    </FileLinks>
  );
}
