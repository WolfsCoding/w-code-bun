import {
  ALargeSmall,
  Box,
  CodeXml,
  Component,
  File,
  Folder,
  Hash,
  KeyRound,
  Lightbulb,
  List,
  Package,
  Palette,
  PencilRuler,
  Ruler,
  Shapes,
  Tag,
  Type,
  Variable,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import { lineStarts } from "../model";
import { positionBounds } from "../source";
import { syntax } from "../syntax";
import type {
  Completion,
  CompletionDetail,
  CompletionKind,
  Fix,
  Hover,
  Problem,
  SignatureHelp,
} from "./protocol";

/** A box that follows a place in the text, and flips to the side that has room for it. */
export function Popup({
  input,
  starts,
  at,
  above = false,
  inset = 0,
  lead = false,
  className,
  children,
  ...rest
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  starts: number[];
  at: number;
  above?: boolean;
  /** Moves the box left, to line its text up with the text it belongs to. */
  inset?: number;
  /** Only the first child places the box, so what loads beside it later cannot move it. */
  lead?: boolean;
} & HTMLAttributes<HTMLDivElement>) {
  const box = useRef<HTMLDivElement>(null);
  // The place moves with every scroll and edit, and only the painted text knows where it is.
  useLayoutEffect(() => {
    const node = box.current!;
    const field = input.current;
    const place = field && positionBounds(field, starts, at);
    const view = field?.getBoundingClientRect();
    if (!place || !view || place.bottom < view.top || place.top > view.bottom) {
      node.style.visibility = "hidden";
      return;
    }
    const frame = field!.parentElement!.getBoundingClientRect();
    const over = place.top - frame.top - 4;
    const under = frame.bottom - place.bottom - 4;
    node.style.removeProperty("--we-room");
    const size = (lead && (node.firstElementChild as HTMLElement | null)) || node;
    const height = size.offsetHeight;
    const up = above ? over >= height || over > under : under < height && over > under;
    node.toggleAttribute("data-up", up);
    node.style.setProperty("--we-room", Math.max(0, up ? over : under) + "px");
    node.style.top = up ? "" : place.bottom - frame.top + 2 + "px";
    node.style.bottom = up ? frame.bottom - place.top + 2 + "px" : "";
    node.style.left =
      Math.max(0, Math.min(place.left - frame.left - inset, frame.width - size.offsetWidth)) + "px";
    node.style.visibility = "";
  });
  return (
    <div ref={box} className={"we-popup " + (className ?? "")} {...rest}>
      {children}
    </div>
  );
}

// Signatures are written in TypeScript whatever the file, so its scripts all read as one.
const like = (path: string) => (/\.[cm]?[jt]sx?$/i.test(path) ? ".ts" : path);
const fences: Record<string, string> = {
  ts: ".ts",
  typescript: ".ts",
  tsx: ".tsx",
  js: ".js",
  javascript: ".js",
  jsx: ".jsx",
  json: ".json",
  css: ".css",
  html: ".html",
};

/** Code painted with the colors of the editor. `path` names a file of the same language. */
export function Code({ text, path }: { text: string; path: string }) {
  const lines = useMemo(() => {
    const starts = lineStarts(text);
    // A name of its own keeps the parse of the open document out of the way.
    const { rows } = syntax(text, "\0" + like(path), starts);
    return starts.map((start, i) => {
      const end = (starts[i + 1] ?? text.length + 1) - 1;
      const nodes: ReactNode[] = [];
      let at = start;
      for (const token of rows[i] ?? []) {
        if (token.start > at) nodes.push(text.slice(at, token.start));
        nodes.push(
          <span key={token.start} className={"we-" + token.kind}>
            {text.slice(token.start, token.end)}
          </span>,
        );
        at = token.end;
      }
      if (at < end) nodes.push(text.slice(at, end));
      return <div key={i}>{nodes.length ? nodes : "\n"}</div>;
    });
  }, [text, path]);
  return <div className="we-snippet">{lines}</div>;
}

const inline =
  /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\([^)\s]+\)|\{@link(?:code|plain)?\s+([^}\s|]+)(?:[\s|]+([^}]+))?\}|(^@\w+)/g;
function prose(text: string) {
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(inline)) {
    if (match.index > at) nodes.push(text.slice(at, match.index));
    const [whole, code, strong, link, target, title, tag] = match;
    if (code ?? target) nodes.push(<code key={match.index}>{code ?? title ?? target}</code>);
    else if (strong) nodes.push(<b key={match.index}>{strong}</b>);
    else if (tag) nodes.push(<i key={match.index}>{tag}</i>);
    else nodes.push(link.replaceAll("`", ""));
    at = match.index + whole.length;
  }
  if (at < text.length) nodes.push(text.slice(at));
  return nodes;
}

/** The small part of Markdown that documentation comments use. */
export function Docs({ text, path }: { text: string; path: string }) {
  const blocks = useMemo(() => {
    const nodes: ReactNode[] = [];
    // Odd pieces are fenced code, and the first line of one names its language.
    for (const [i, piece] of text.split(/^```/m).entries()) {
      if (i % 2) {
        const [, name, code] = /^(.*)\n([\s\S]*)$/.exec(piece) ?? [];
        if (code?.trim())
          nodes.push(
            <Code key={i} text={code.trimEnd()} path={fences[name.trim().toLowerCase()] ?? path} />,
          );
        continue;
      }
      for (const [j, paragraph] of piece.split(/\n{2,}/).entries()) {
        if (!paragraph.trim()) continue;
        const items = paragraph.split("\n");
        nodes.push(
          items.every((line) => /^\s*[-*] /.test(line)) ? (
            <ul key={i + "-" + j}>
              {items.map((line, k) => (
                <li key={k}>{prose(line.replace(/^\s*[-*] /, ""))}</li>
              ))}
            </ul>
          ) : (
            <p key={i + "-" + j}>{prose(paragraph.trim())}</p>
          ),
        );
      }
    }
    return nodes;
  }, [text, path]);
  return <div className="we-docs">{blocks}</div>;
}

const icons: Record<CompletionKind, [LucideIcon, string]> = {
  method: [Box, "function"],
  function: [Box, "function"],
  constructor: [Box, "function"],
  field: [Wrench, "type"],
  property: [Wrench, "type"],
  variable: [Variable, "type"],
  constant: [Variable, "type"],
  class: [Shapes, "variable"],
  interface: [Component, "type"],
  type: [Type, "type"],
  enum: [List, "variable"],
  enumMember: [List, "type"],
  module: [Package, "id"],
  keyword: [KeyRound, "keyword"],
  snippet: [PencilRuler, "id"],
  tag: [CodeXml, "tag"],
  attribute: [Tag, "variable"],
  value: [Hash, "string"],
  unit: [Ruler, "string"],
  color: [Palette, "string"],
  file: [File, "id"],
  folder: [Folder, "id"],
  word: [ALargeSmall, "comment"],
};

export type Row = {
  item: Completion;
  /** The offsets of the label that match what was typed. */
  marks: number[];
  score: number;
  /** What accepting the item replaces. */
  from: number;
  to: number;
};

function marked(label: string, marks: number[]) {
  const nodes: ReactNode[] = [];
  let at = 0;
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i];
    while (marks[i + 1] === marks[i] + 1) i++;
    if (start > at) nodes.push(label.slice(at, start));
    nodes.push(<b key={start}>{label.slice(start, marks[i] + 1)}</b>);
    at = marks[i] + 1;
  }
  if (at < label.length) nodes.push(label.slice(at));
  return nodes;
}

// Keeps the chosen row in view. The list scrolls itself, so nothing around it moves.
function useChosen(index: number, count: number) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = list.current;
    const row = node?.children[index] as HTMLElement | undefined;
    if (!node || !row) return;
    const top = row.offsetTop - node.offsetTop;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (top + row.offsetHeight > node.scrollTop + node.clientHeight)
      node.scrollTop = top + row.offsetHeight - node.clientHeight;
  }, [index, count]);
  return list;
}

export function Suggestions({
  id,
  rows,
  index,
  detail,
  path,
  accept,
}: {
  id: string;
  rows: Row[];
  index: number;
  detail?: CompletionDetail;
  path: string;
  accept: (row: Row) => void;
}) {
  const list = useChosen(index, rows.length);
  return (
    <>
      <div ref={list} id={id} className="we-list" role="listbox" aria-label="Suggestions">
        {rows.map((row, i) => {
          const { item } = row;
          const [Icon, tone] = icons[item.kind];
          return (
            <div
              key={i}
              id={id + "-" + i}
              role="option"
              aria-label={item.label}
              aria-description={item.detail}
              aria-selected={i === index}
              className={item.deprecated ? "we-old" : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                accept(row);
              }}
            >
              <Icon size={14} style={{ color: "var(--we-" + tone + ")" }} />
              <span>{marked(item.label, row.marks)}</span>
              {item.detail && <small>{item.detail}</small>}
            </div>
          );
        })}
      </div>
      {(detail?.signature || detail?.documentation) && (
        <div className="we-info">
          {detail.signature && <Code text={detail.signature} path={path} />}
          {detail.documentation && <Docs text={detail.documentation} path={path} />}
        </div>
      )}
    </>
  );
}

export function Signature({ help, path }: { help: SignatureHelp; path: string }) {
  const signature = help.signatures[help.active] ?? help.signatures[0];
  if (!signature) return null;
  const parameter = signature.parameters[help.parameter];
  const { label } = signature;
  return (
    <>
      <div className="we-call">
        {parameter ? (
          <>
            {label.slice(0, parameter.start)}
            <b>{label.slice(parameter.start, parameter.end)}</b>
            {label.slice(parameter.end)}
          </>
        ) : (
          label
        )}
        {help.signatures.length > 1 && (
          <small>
            {help.signatures.indexOf(signature) + 1}/{help.signatures.length}
          </small>
        )}
      </div>
      {parameter?.documentation && <Docs text={parameter.documentation} path={path} />}
      {signature.documentation && <Docs text={signature.documentation} path={path} />}
    </>
  );
}

export function Quick({ problems, value, path }: { problems: Problem[]; value?: Hover; path: string }) {
  return (
    <>
      {problems.map((problem, i) => (
        <div key={i} className={"we-message we-" + problem.severity}>
          {problem.message} <span>{problem.code}</span>
        </div>
      ))}
      {value?.signature && <Code text={value.signature} path={path} />}
      {value?.documentation && <Docs text={value.documentation} path={path} />}
    </>
  );
}

export function Fixes({
  id,
  items,
  index,
  apply,
}: {
  id: string;
  items: Fix[];
  index: number;
  apply: (fix: Fix) => void;
}) {
  const list = useChosen(index, items.length);
  return (
    <div ref={list} id={id} className="we-list" role="listbox" aria-label="Quick fixes">
      {items.map((item, i) => (
        <div
          key={i}
          id={id + "-" + i}
          role="option"
          aria-selected={i === index}
          onMouseDown={(e) => {
            e.preventDefault();
            apply(item);
          }}
        >
          <Lightbulb size={14} style={{ color: "var(--we-variable)" }} />
          <span>{item.title}</span>
        </div>
      ))}
    </div>
  );
}

export function NameField({
  name,
  submit,
  stop,
}: {
  name: string;
  submit: (name: string) => void;
  /** Ends the rename. `focus` hands the keyboard back to the text. */
  stop: (focus: boolean) => void;
}) {
  return (
    <input
      aria-label="New name"
      defaultValue={name}
      size={Math.max(12, name.length + 4)}
      spellCheck={false}
      autoComplete="off"
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => stop(false)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Enter") submit(e.currentTarget.value.trim());
        else stop(true);
      }}
    />
  );
}
