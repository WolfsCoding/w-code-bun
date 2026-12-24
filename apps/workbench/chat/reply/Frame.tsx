import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CircleStop, Maximize2, X } from "lucide-react";
import type { ToolStep } from "../../../../packages/agents";
import {
  contextChanged,
  escaped,
  frameOf,
  minHeight,
  openLink,
  sizeChanged,
  type FrameLink,
  type FrameTheme,
} from "../../../../packages/protocol/frame";
import { Modal } from "../../ui/dialogs";
import { AppFrame } from "./AppFrame";
import { guardFocus } from "./frameFocus";
import { heightFollower } from "./frameHeight";
import { grown } from "./grown";

const names: Record<string, string> = {
  background: "surface",
  foreground: "fg",
  muted: "raised",
  "muted-foreground": "muted",
  card: "raised",
  "card-foreground": "fg",
  popover: "menu",
  "popover-foreground": "fg",
  secondary: "hover",
  "secondary-foreground": "fg",
  ring: "blue",
  primary: "button",
  accent: "blue",
  "accent-surface": "active",
  "accent-surface-foreground": "fg",
  destructive: "negative",
  "destructive-foreground": "negative",
  success: "positive",
  "success-foreground": "positive",
  info: "blue",
  "info-foreground": "blue",
  "code-background": "raised",
  "code-foreground": "fg",
  "chart-1": "blue",
};
const series = {
  light: ["#0d9488", "#d97706", "#9333ea", "#e11d48", "#65a30d"],
  dark: ["#2dd4bf", "#fbbf24", "#c084fc", "#fb7185", "#a3e635"],
};

export function themeAt(element: Element): FrameTheme {
  const style = getComputedStyle(element);
  const value = (name: string) => style.getPropertyValue("--" + name).trim();
  const scheme = element.closest("[data-theme=light]") ? "light" : "dark";
  const edge = `color-mix(in srgb, ${value("fg")} 16%, transparent)`;
  const warning = scheme === "light" ? "#b45309" : "#fbbf24";
  return {
    scheme,
    variables: {
      ...Object.fromEntries(Object.entries(names).map(([name, own]) => ["--" + name, value(own)])),
      ...Object.fromEntries(series[scheme].map((color, index) => [`--chart-${index + 2}`, color])),
      "--border": edge,
      "--input": edge,
      "--primary-foreground": "#fff",
      "--accent-foreground": value("surface"),
      "--warning": warning,
      "--warning-foreground": warning,
      "--radius": "10px",
      "--font-sans": style.fontFamily,
      "--font-mono": value("font-mono") || "Consolas, monospace",
    },
  };
}

/** Calls `changed` after each theme change around the element. */
export function watchTheme(element: Element, changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(element.closest(".workbench")!, { attributeFilter: ["style", "data-theme"] });
  return () => observer.disconnect();
}
/** A page can send what it likes. Anything it opens needs the reader to have just used it. */
export const usedByReader = (frame: HTMLIFrameElement) =>
  document.activeElement === frame && navigator.userActivation.isActive;

/**
 * A page from an agent. It is untrusted: it has an origin of its own and reaches the workbench
 * only through the messages read here.
 */
function Frame({
  id,
  title,
  height,
  stop,
  close,
}: FrameLink & { stop: () => void; close?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [scheme, setScheme] = useState("light");
  const [fit, setFit] = useState(height);
  const [follow] = useState(heightFollower);
  useLayoutEffect(() => {
    const el = frame.current!;
    // The page loads once. A later theme reaches it as a message.
    setSrc(`/frame/${id}#theme=${encodeURIComponent(JSON.stringify(themeAt(el)))}`);
    const tell = () => {
      const { scheme, variables } = themeAt(el);
      setScheme(scheme);
      const params = { theme: scheme, styles: { variables } };
      el.contentWindow?.postMessage({ jsonrpc: "2.0", method: contextChanged, params }, "*");
    };
    const unwatch = watchTheme(el, tell);
    el.addEventListener("load", tell);
    return () => {
      unwatch();
      el.removeEventListener("load", tell);
    };
  }, [id]);
  useLayoutEffect(() => {
    const heard = ({ source, data, timeStamp }: MessageEvent) => {
      const el = frame.current!;
      if (source !== el.contentWindow || typeof data !== "object") return;
      const { method, params } = data ?? {};
      if (method === sizeChanged && Number.isFinite(params?.height))
        return setFit(follow(params.height, timeStamp));
      if (method === escaped && document.activeElement === el) return close?.();
      if (method === openLink && usedByReader(el) && /^https?:\/\//i.test(params?.url))
        window.open(params.url, "_blank", "noopener,noreferrer");
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, [close, follow]);
  useEffect(() => {
    let times = 0;
    return guardFocus(frame.current!, () => ++times > 4 && stop());
  }, [stop]);
  useLayoutEffect(() => {
    grown(frame.current!);
  }, [fit]);
  return (
    <iframe
      ref={frame}
      className="chat-frame"
      aria-label={title}
      src={src}
      // Never allow-same-origin, which would let the page act as the workbench.
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      loading={close ? "eager" : "lazy"}
      // Until the page has loaded the frame is light. Another scheme here would make it flash white.
      style={{ height: Math.max(minHeight, fit), colorScheme: scheme }}
    />
  );
}

export const Stopped = ({ title }: { title: string }) => (
  <p className="chat-visual-stopped" role="status">
    <CircleStop />
    {title} was stopped because it kept taking the keyboard.
  </p>
);

function Visual(link: FrameLink) {
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  const [stopped, setStopped] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const stop = useCallback(() => {
    setStopped(true);
    setOpen(false);
  }, []);
  if (stopped) return <Stopped title={link.title} />;
  return (
    <div
      className="chat-visual"
      // It does not match :hover while the mouse is over the page.
      data-over={over}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
    >
      <Frame {...link} stop={stop} />
      <button data-tip aria-label="Open full screen" onClick={() => setOpen(true)}>
        <Maximize2 />
      </button>
      {open && (
        <Modal label={link.title} className="chat-viewer" close={close}>
          <header className="row">
            <span className="fill clip">{link.title}</span>
            <button data-initial-focus data-tip aria-label="Close" onClick={close}>
              <X />
            </button>
          </header>
          <div className="chat-frame-page">
            <Frame {...link} stop={stop} close={close} />
          </div>
        </Modal>
      )}
    </div>
  );
}

/** The pages an agent showed with its tools, and the apps of the tools it called. */
export const Visuals = ({
  steps = [],
  addToDraft,
}: {
  steps?: ToolStep[];
  addToDraft: (text: string) => void;
}) =>
  steps.map((step) => {
    if (step.app) return <AppFrame key={step.id} app={step.app} addToDraft={addToDraft} />;
    const link = frameOf(step);
    return link && <Visual key={step.id} {...link} />;
  });
