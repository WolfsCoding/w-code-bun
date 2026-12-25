import { Suspense, use, useMemo } from "react";
import { grown } from "./grown";

type Katex = typeof import("katex").default;
let loading: Promise<Katex | null> | undefined;
// Only a reply with math in it loads KaTeX. After a failure the next one tries again.
const load = () =>
  (loading ??= import("katex").then(
    (module) => module.default,
    () => {
      loading = undefined;
      return null;
    },
  ));

function Typeset({ tex, display }: { tex: string; display: boolean }) {
  const katex = use(load());
  const html = useMemo(() => {
    try {
      return katex
        ?.renderToString(tex, {
          displayMode: display,
          // MathML needs neither KaTeX's fonts nor its styles.
          output: "mathml",
          // Leaves out links, images and HTML attributes.
          trust: false,
          strict: "ignore",
          maxSize: 20,
          maxExpand: 1000,
        })
        .replace(/<annotation[^]*<\/annotation>/, "");
    } catch {
      return undefined;
    }
  }, [katex, tex, display]);
  if (!html) return <code>{tex}</code>;
  return (
    <span
      ref={(element) => void (element && grown(element))}
      className={display ? "chat-math scroll" : undefined}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** TeX as math. It shows as its source until KaTeX is there and when KaTeX cannot read it. */
export function Formula(props: { tex: string; display: boolean }) {
  return (
    <Suspense fallback={<code>{props.tex}</code>}>
      <Typeset {...props} />
    </Suspense>
  );
}
