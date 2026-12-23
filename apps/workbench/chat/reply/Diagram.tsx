import { use, useEffect, useRef, useState } from "react";
import type { Mounted } from "pele/lazy";
import { CodeBlock, CodeFrame } from "./CodeBlock";
import { grown } from "./grown";
import { GalleryContext } from "./images";

const colors = [
  ..."bg fg muted line surface surface-alt border accent critical".split(" "),
  ...Array.from({ length: 8 }, (_, index) => "series-" + (index + 1)),
].map((name) => "--pele-" + name);

let shown: string | undefined;
/** The drawing as an image of its own, which cannot take the colors from the page. */
function imageOf(svg: SVGSVGElement) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const style = getComputedStyle(svg);
  for (const name of colors) copy.style.setProperty(name, style.getPropertyValue(name));
  copy.style.maxWidth = "none";
  // A small diagram opens at twice its size.
  const { width, height } = svg.viewBox.baseVal;
  copy.setAttribute("width", String(width * 2));
  copy.setAttribute("height", String(height * 2));
  if (shown) URL.revokeObjectURL(shown);
  shown = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" }),
  );
  return shown;
}

/** Draws into `box`. Only a reply with a diagram loads the renderer and that diagram's type. */
async function draw(
  box: HTMLElement,
  source: string,
  signal: AbortSignal,
  onRender: () => void,
  onError: (error: unknown) => void,
): Promise<Mounted | undefined> {
  const [pele, { default: purify }] = await Promise.all([import("pele/lazy"), import("dompurify")]);
  await pele.load(pele.detectType(source));
  if (signal.aborted) return;
  return pele.mount(box, source, {
    links: false,
    images: false,
    zoom: false,
    autoDirection: false,
    fontFamily: getComputedStyle(box).fontFamily,
    // Pele escapes the text of a diagram. This holds if it ever misses something.
    sanitize: (svg) =>
      purify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ["a", "image", "foreignObject", "style"],
        FORBID_ATTR: ["href", "xlink:href", "src", "srcset"],
        RETURN_DOM_FRAGMENT: true,
      }) ?? document.createDocumentFragment(),
    onRender,
    onError,
  });
}

/** A Mermaid diagram. It shows as code until it is drawn, when it has a mistake and on request. */
export function Diagram({ source }: { source: string }) {
  const [code, showCode] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLSpanElement>(null);
  const open = use(GalleryContext);
  useEffect(() => {
    if (code) return;
    const stop = new AbortController();
    const fail = (reason: unknown) => {
      if (stop.signal.aborted) return;
      setDrawn(false);
      // The lines after the first one draw an arrow under the mistake, for a terminal.
      const [message] = (reason instanceof Error ? reason.message : String(reason)).split("\n");
      setError(message.replace(/:$/, ""));
    };
    const done = () => {
      setError("");
      setDrawn(true);
    };
    const drawing = draw(box.current!, source, stop.signal, done, fail).catch(fail);
    return () => {
      stop.abort();
      setDrawn(false);
      void drawing.then((mounted) => mounted?.destroy());
    };
  }, [source, code]);
  useEffect(() => {
    if (drawn) grown(box.current!);
  }, [drawn]);
  const toggle = <button onClick={() => showCode(!code)}>{code ? "Show diagram" : "Show code"}</button>;
  return (
    <>
      {error && !code && <p role="alert">Unable to draw this diagram: {error}</p>}
      {!drawn && <CodeBlock language="mermaid" text={source} tools={code && toggle} />}
      {!code && (
        <div className={drawn ? undefined : "chat-diagram-pending"}>
          <CodeFrame language="mermaid" text={source} tools={toggle}>
            <button
              className="chat-diagram"
              aria-label="View Diagram"
              onClick={() =>
                open?.({
                  images: [{ src: imageOf(box.current!.querySelector("svg")!), alt: "Diagram" }],
                  index: 0,
                })
              }
            >
              <span ref={box} />
            </button>
          </CodeFrame>
        </div>
      )}
    </>
  );
}
