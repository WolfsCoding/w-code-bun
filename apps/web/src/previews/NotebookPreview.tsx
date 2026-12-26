import { useDeferredValue, useMemo, useState } from "react";
import { CodeBlock, MarkdownText, PlaceContext, type Place } from "./MarkdownPreview";
import { parseNotebook, type NotebookOutput } from "./notebook";

const step = 50;

function Output({ output }: { output: NotebookOutput }) {
  if (output.kind === "image") return <img src={output.url} alt="Output" />;
  if (output.kind === "markdown") return <MarkdownText text={output.text} />;
  return <pre data-kind={output.kind}>{output.text}</pre>;
}

/** Shows the saved cells and outputs of a notebook. It never runs code. */
export function NotebookPreview({ text, path, url, open }: Place & { text: string }) {
  const [visible, setVisible] = useState(step);
  const latest = useDeferredValue(text);
  const read = useMemo(() => {
    try {
      return parseNotebook(latest);
    } catch (error) {
      return (error as Error).message;
    }
  }, [latest]);
  if (typeof read === "string") return <div className="welcome">{read}</div>;
  const { cells, language } = read;
  return (
    <div className="preview-scroll" tabIndex={0} role="region" aria-label="Notebook preview">
      <PlaceContext value={{ path, url, open }}>
        <article className="preview-markdown preview-notebook">
          {!cells.length && <p>This notebook is empty.</p>}
          {cells.slice(0, visible).map((cell, i) => (
            <section key={i} aria-label={`Cell ${i + 1}`}>
              {cell.kind === "markdown" ? (
                <MarkdownText text={cell.source} />
              ) : (
                cell.source && (
                  <CodeBlock text={cell.source} language={cell.kind === "raw" ? "txt" : language} />
                )
              )}
              {cell.outputs.map((output, j) => (
                <Output key={j} output={output} />
              ))}
            </section>
          ))}
          {visible < cells.length && (
            <button onClick={() => setVisible(visible + step)}>
              Show more cells ({cells.length - visible} left)
            </button>
          )}
        </article>
      </PlaceContext>
    </div>
  );
}
