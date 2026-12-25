import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import { ariaKey, shownKey } from "../../../packages/preferences/keys";
import type { Attachment } from "../../../packages/protocol";
import { copyToHost } from "../app/api";
import { inlineText } from "../chat/files";
import { FindBar } from "./FindBar";
import type { Tab } from "./layout";
import { Popup, type Menu } from "./Popup";
import { outputName, selectedOutput, type Output } from "./selection";
import { label } from "./useTerminal";
import "./tools.css";

/** Adds to the message of the thread a terminal belongs to. */
export type AddToChat = (thread: string, output: Promise<Attachment>) => void;

/** The output as an attachment. Long output is a file the agent opens, like a long paste. */
async function outputAttachment(label: string, output: Output): Promise<Attachment> {
  const name = outputName(label, output);
  const file = new File([output.text], name);
  if (file.size <= inlineText) return { name, text: output.text };
  return { name, file: await copyToHost(file, () => {}), size: file.size };
}

/** Goes back to the newest output. It shows while the terminal is scrolled up. */
function Latest({ terminal, shown, start }: Pick<Tab, "terminal"> & { shown: boolean; start: unknown }) {
  const [above, setAbove] = useState(false);
  useEffect(() => {
    const term = terminal.current;
    if (!shown || !term) return;
    const update = () => {
      const { viewportY, baseY } = term.buffer.active;
      setAbove(viewportY < baseY);
    };
    update();
    const drawn = term.onRender(update);
    return () => drawn.dispose();
  }, [shown, start]);
  if (!above) return null;
  return (
    <button
      className="term-latest"
      data-tip
      aria-label="Jump to latest output"
      aria-keyshortcuts={ariaKey("scrollTerminalBottom")}
      onClick={() => {
        terminal.current?.scrollToBottom();
        terminal.current?.focus();
      }}
    >
      <ArrowDown />
    </button>
  );
}

/** The screen of a terminal, with what helps to read its output and pass it on. */
export function SessionTools({
  tab,
  thread,
  addToChat,
  shown,
  start,
  children,
}: {
  tab: Tab;
  thread: string;
  /** Missing while the thread takes no messages. */
  addToChat?: AddToChat;
  shown: boolean;
  /** Changes when the tab gets a new terminal. */
  start: unknown;
  children: ReactNode;
}) {
  const [opened, open] = useState(0);
  const [menu, show] = useState<Menu | null>(null);
  tab.find.current = () => open((times) => times + 1);
  function context(e: MouseEvent) {
    const term = tab.terminal.current;
    if (!term) return;
    e.preventDefault();
    // A program that reads the mouse got this click.
    if (term.modes.mouseTrackingMode !== "none" && !e.shiftKey) return;
    const output = selectedOutput(term);
    show({
      x: e.clientX,
      y: e.clientY,
      items: [
        [
          "Add to Chat",
          output &&
            addToChat &&
            (() => {
              addToChat(thread, outputAttachment(label(tab), output));
              term.clearSelection();
            }),
        ],
        [
          "Copy",
          term.hasSelection()
            ? () => void navigator.clipboard.writeText(term.getSelection()).catch(() => {})
            : undefined,
          shownKey("copyTerminal"),
        ],
        [
          "Paste",
          () =>
            void navigator.clipboard
              .readText()
              .then((text) => term.paste(text))
              .catch(() => {}),
          shownKey("pasteTerminal"),
        ],
        ["Select All", () => term.selectAll(), shownKey("selectAllTerminal")],
        ["Find", () => tab.find.current(), shownKey("findTerminal")],
        ["Jump to Latest", () => term.scrollToBottom(), shownKey("scrollTerminalBottom")],
      ],
    });
  }
  return (
    <>
      <div className="term-output" onContextMenu={context}>
        {children}
      </div>
      <Latest terminal={tab.terminal} {...{ shown, start }} />
      {opened > 0 && <FindBar terminal={tab.terminal} opened={opened} close={() => open(0)} />}
      {menu && (
        <Popup
          menu={menu}
          dismiss={() => {
            show(null);
            tab.terminal.current?.focus();
          }}
        />
      )}
    </>
  );
}
