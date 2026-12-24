import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Minimize2 } from "lucide-react";
import { escaped, minHeight, type AppLink } from "../../../../packages/protocol/frame";
import { call } from "../../app/api";
import { ConfirmDialog, type Confirmation } from "../../ui/dialogs";
import { appHost, appVariables, type DisplayMode } from "./appHost";
import { guardFocus } from "./frameFocus";
import { heightFollower } from "./frameHeight";
import { Stopped, themeAt, usedByReader, watchTheme } from "./Frame";
import { grown } from "./grown";

type Props = { app: AppLink; addToDraft: (text: string) => void };

/** The app of an MCP server with the call it shows. It reaches only what `appHost` answers. */
export function AppFrame(props: Props) {
  const [stopped, setStopped] = useState(false);
  const stop = useCallback(() => setStopped(true), []);
  return stopped ? <Stopped title={props.app.title} /> : <Running {...props} stop={stop} />;
}

function Running({ app, addToDraft, stop }: Props & { stop: () => void }) {
  const { id, server, title } = app;
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const mode = useRef<DisplayMode>("inline");
  const host = useRef<ReturnType<typeof appHost>>(undefined);
  const [src, setSrc] = useState<string>();
  const [scheme, setScheme] = useState("light");
  const [height, setHeight] = useState(320);
  const [border, setBorder] = useState(false);
  const [full, setFull] = useState(false);
  const [question, setQuestion] = useState<Confirmation & { cancelled: () => void }>();

  const display = useCallback((next: DisplayMode) => {
    if (mode.current === next) return;
    mode.current = next;
    // The element stays where it is, as moving a frame would load its page again.
    if (next === "fullscreen") box.current?.showPopover();
    else if (box.current?.matches(":popover-open")) box.current.hidePopover();
    setFull(next === "fullscreen");
    host.current?.contextChanged();
  }, []);

  useLayoutEffect(() => {
    const el = frame.current!;
    const follow = heightFollower();
    function requireUse() {
      if (!usedByReader(el)) throw Error("The reader has to use the app first.");
    }
    /** Resolves once the reader agrees. The question takes the focus, so an app cannot repeat it. */
    function ask(question: Omit<Confirmation, "onConfirm">) {
      requireUse();
      return new Promise<void>((resolve, reject) => {
        const cancelled = () => reject(Error("Declined by the user."));
        flushSync(() => {
          display("inline");
          setQuestion({ ...question, onConfirm: resolve, cancelled });
        });
      });
    }
    const made = appHost((message) => el.contentWindow?.postMessage(message, "*"), {
      context() {
        const theme = themeAt(el);
        const { clientWidth: width, clientHeight } = el;
        return {
          theme: theme.scheme,
          styles: { variables: appVariables(theme) },
          displayMode: mode.current,
          availableDisplayModes: ["inline", "fullscreen"],
          containerDimensions:
            mode.current === "fullscreen"
              ? { width, height: clientHeight }
              : { width, maxHeight: 20_000 },
          platform: "web",
          locale: navigator.language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
      },
      async open() {
        const view = await call("openApp", id);
        setBorder(view.border);
        return view;
      },
      async callTool(name, input) {
        let answer = await call("callAppTool", id, name, input, false);
        if ("ask" in answer) {
          await ask({
            title: `Allow ${server} to run ${answer.ask}?`,
            description: JSON.stringify(input, null, 2),
            confirmLabel: "Allow",
          });
          answer = await call("callAppTool", id, name, input, true);
        }
        if ("ask" in answer) throw Error("The tool was not allowed.");
        return answer.result;
      },
      readResource: (uri) => call("readAppResource", id, uri),
      openLink(url) {
        requireUse();
        window.open(url, "_blank", "noopener,noreferrer");
      },
      async message(text) {
        await ask({
          title: `Add this message from ${server} to your draft?`,
          description: text,
          confirmLabel: "Add to draft",
        });
        addToDraft(text);
      },
      display(next) {
        if (next === "inline" || usedByReader(el)) display(next);
        return mode.current;
      },
      resize(height) {
        if (mode.current === "inline") setHeight(follow(height, performance.now()));
      },
    });
    host.current = made;
    const heard = ({ source, data }: MessageEvent) => {
      if (source !== el.contentWindow) return;
      if (data?.method === escaped) return usedByReader(el) && display("inline");
      made.receive(data);
    };
    window.addEventListener("message", heard);
    setSrc(`/frame/${id}#theme=${themeAt(el).scheme}`);
    let width = 0;
    const tell = () => {
      setScheme(themeAt(el).scheme);
      made.contextChanged();
    };
    const sized = new ResizeObserver(() => {
      if (el.clientWidth !== width) tell();
      width = el.clientWidth;
    });
    sized.observe(el);
    const unwatch = watchTheme(el, tell);
    return () => {
      window.removeEventListener("message", heard);
      sized.disconnect();
      unwatch();
    };
  }, [id, server, addToDraft, display]);
  useEffect(() => {
    let times = 0;
    return guardFocus(frame.current!, () => ++times > 4 && stop());
  }, [stop]);
  useLayoutEffect(() => {
    grown(frame.current!);
  }, [height]);

  return (
    <div className="chat-app" style={{ height: Math.max(minHeight, height) }}>
      <div
        ref={box}
        popover="auto"
        className={"chat-app-box" + (border ? " bordered" : "")}
        // Escape and the browser close it too.
        onToggle={(event) => event.newState === "closed" && display("inline")}
      >
        {full && (
          <header className="row">
            <span className="fill clip">{title}</span>
            <button data-tip aria-label="Exit full screen" onClick={() => display("inline")}>
              <Minimize2 />
            </button>
          </header>
        )}
        <div className="chat-app-page">
          <iframe
            ref={frame}
            className="chat-frame"
            aria-label={`${title} from ${server}`}
            src={src}
            // Never allow-same-origin, which would let the app act as the workbench.
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            loading="lazy"
            style={{ colorScheme: scheme }}
          />
        </div>
      </div>
      {question && (
        <ConfirmDialog
          dialog={question}
          close={() => {
            // Does nothing after the reader agreed.
            question.cancelled();
            setQuestion(undefined);
          }}
        />
      )}
    </div>
  );
}
