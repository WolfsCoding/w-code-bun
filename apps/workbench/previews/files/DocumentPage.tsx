import { createElement, Fragment, useEffect, useState } from "react";
import type { Block, Run } from "./blocks";

export type Picture = (path: string) => Promise<Blob | undefined>;
const step = 400;

function PackedImage({ path, picture }: { path: string; picture: Picture }) {
  const [url, set] = useState<string>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let made: string | undefined;
    let alive = true;
    picture(path).then(
      (blob) => {
        if (!alive) return;
        if (blob) set((made = URL.createObjectURL(blob)));
        else fail(true);
      },
      () => alive && fail(true),
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, picture]);
  if (failed) return <span className="preview-missing">Picture in a format that cannot be shown</span>;
  return url ? <img src={url} alt="" onError={() => fail(true)} /> : null;
}
function Runs({ runs, picture }: { runs: Run[]; picture: Picture }) {
  return runs.map(({ text, marks = [], href, picture: path }, i) => {
    if (path) return <PackedImage key={i} {...{ path, picture }} />;
    const shown = marks.reduce<React.ReactNode>((inner, mark) => createElement(mark, null, inner), text);
    return href && /^(https?|mailto):/i.test(href) ? (
      <a key={i} href={href} target="_blank" rel="noopener noreferrer">
        {shown}
      </a>
    ) : (
      <Fragment key={i}>{shown}</Fragment>
    );
  });
}
function Blocks({ blocks, picture }: { blocks: Block[]; picture: Picture }) {
  return blocks.map((block, i) => {
    if (block.kind === "part")
      return (
        <div key={i} className="preview-part">
          {block.title}
        </div>
      );
    if (block.kind === "table")
      return (
        <table key={i}>
          <tbody>
            {block.rows.map((row, j) => (
              <tr key={j}>
                {row.map((cell, k) => (
                  <td key={k} colSpan={cell.columns}>
                    <Blocks blocks={cell.blocks} picture={picture} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    const { runs, level, align, marker, depth = 0 } = block;
    return createElement(
      level ? "h" + level : "p",
      {
        key: i,
        style: { textAlign: align, marginLeft: marker === undefined ? undefined : depth * 24 },
        "data-item": marker === undefined ? undefined : true,
      },
      marker !== undefined && <span>{marker}</span>,
      <Runs runs={runs} picture={picture} />,
    );
  });
}

/** The text, tables and pictures of a document, to read. A file is untrusted, and none of it runs. */
export function DocumentPage({
  blocks,
  picture,
  note,
}: {
  blocks: Block[];
  picture: Picture;
  note: string;
}) {
  const [visible, show] = useState(step);
  return (
    <>
      <div className="preview-scroll" tabIndex={0} role="region" aria-label="Document preview">
        <article className="preview-markdown preview-document">
          {!blocks.length && <p>This document is empty.</p>}
          <Blocks blocks={blocks.slice(0, visible)} picture={picture} />
          {visible < blocks.length && (
            <button onClick={() => show(visible + step * 5)}>Show more of this long document</button>
          )}
        </article>
      </div>
      <footer className="row preview-bar">{note}</footer>
    </>
  );
}
