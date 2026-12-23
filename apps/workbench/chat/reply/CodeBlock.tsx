import { useState, type ReactNode } from "react";
import { usePreferences } from "../../settings/context";
import { Copy } from "./Copy";

export function CodeFrame({
  language,
  text,
  tools,
  children,
}: {
  language: string;
  text: string;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="chat-code">
      <div className="row">
        <small className="fill">{language}</small>
        {tools}
        <Copy text={text} title="Copy code" />
      </div>
      {children}
    </div>
  );
}

export function CodeBlock({
  language,
  text,
  tools,
}: {
  language: string;
  text: string;
  tools?: ReactNode;
}) {
  const { wordWrap } = usePreferences();
  const [wrap = wordWrap, toggle] = useState<boolean>();
  return (
    <CodeFrame
      language={language}
      text={text}
      tools={
        <>
          {tools}
          <button onClick={() => toggle(!wrap)}>{wrap ? "Disable line wrap" : "Wrap lines"}</button>
        </>
      }
    >
      <pre style={{ whiteSpace: wrap ? "pre-wrap" : "pre" }}>
        <code>{text}</code>
      </pre>
    </CodeFrame>
  );
}
