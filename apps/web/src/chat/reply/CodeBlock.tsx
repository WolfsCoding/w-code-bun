import { useState, type ReactNode } from "react";
import { Play, WrapText } from "@w-code/icons";
import { FileIcon } from "../../explorer/FileIcon";
import { usePreferences } from "../../settings/context";
import { Copy } from "./Copy";
import { fencePath } from "./fence";
import { Highlighted } from "./Highlighted";

export function CodeFrame({
  language,
  title,
  text,
  tools,
  children,
}: {
  language: string;
  title?: string;
  text: string;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="chat-code">
      <div className="row">
        {title ? (
          <small className="fill chat-code-title">
            <FileIcon path={title} />
            <span className="clip">{title}</span>
          </small>
        ) : (
          <small className="fill">{language}</small>
        )}
        {tools}
        <Copy text={text.replace(/\n$/, "")} title="Copy code" />
      </div>
      {children}
    </div>
  );
}

export function CodeBlock({
  language,
  title,
  text,
  tools,
  run,
}: {
  language: string;
  title?: string;
  text: string;
  tools?: ReactNode;
  /** Runs the block in a terminal. Absent where it is no command or there is no terminal. */
  run?: () => void;
}) {
  const { wordWrap } = usePreferences();
  const [wrap = wordWrap, toggle] = useState<boolean>();
  return (
    <CodeFrame
      language={language}
      title={title}
      text={text}
      tools={
        <>
          {tools}
          <button
            data-tip
            aria-label={wrap ? "Disable line wrap" : "Wrap lines"}
            onClick={() => toggle(!wrap)}
          >
            <WrapText />
          </button>
          {run && (
            <button data-tip aria-label="Run in terminal" onClick={run}>
              <Play />
            </button>
          )}
        </>
      }
    >
      <pre style={{ whiteSpace: wrap ? "pre-wrap" : "pre" }}>
        <Highlighted text={text} path={fencePath(language, title)} />
      </pre>
    </CodeFrame>
  );
}
