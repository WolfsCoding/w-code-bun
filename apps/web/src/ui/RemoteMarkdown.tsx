import { createContext, memo, use, useMemo, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import type { PluggableList } from "unified";
import { useWorkspace } from "../app/workspace";
import {
  GalleryContext,
  ImageViewer,
  ReplyImage,
  SignedContext,
  type Gallery,
} from "../chat/reply/images";
import { usePreferences } from "../settings/context";
import { remarkMath } from "../chat/reply/math";
import { components as reply, plugins, SourceContext } from "../chat/reply/ReplyMarkdown";
import { Checkbox } from "./Checkbox";
import { remarkRemote, remarkTasks, setTask } from "./remoteText";
import "./remote.css";

type Tick = { busy: boolean; toggle: (at: number, done: boolean) => void };
/** Null where the text is not the reader's to change. */
const TickContext = createContext<Tick | null>(null);

const ReplyLink = reply.a as React.FC<React.JSX.IntrinsicElements["a"]>;
const components: Components = {
  ...reply,
  // Without a scheme it would name a file of this project, which the writer did not mean.
  a: (props) =>
    /^(?:https?:\/\/|#user-content-fn)/i.test(props.href ?? "") ? (
      <ReplyLink {...props} />
    ) : (
      <span>{props.children}</span>
    ),
  img({ src, alt = "", width }) {
    if (typeof src !== "string" || !/^https?:\/\//i.test(src)) return <span>{alt}</span>;
    const image = <ReplyImage key={src} src={src} alt={alt} />;
    if (!width) return image;
    return (
      <span className="remote-image" style={{ maxWidth: `min(100%, ${Number(width)}px)` }}>
        {image}
      </span>
    );
  },
  input: function TaskBox({ checked = false }) {
    const tick = use(TickContext);
    return (
      <Checkbox
        size="sm"
        aria-label="Task"
        checked={checked}
        disabled={!tick || tick.busy}
        onChange={(e) => {
          const at = e.currentTarget.closest("li")?.dataset.task;
          if (at) tick?.toggle(Number(at), !checked);
        }}
      />
    );
  },
};
const remotePlugins: PluggableList = [
  ...plugins.filter((plugin) => plugin !== remarkMath),
  [remarkMath, { brackets: false }],
  remarkTasks,
  remarkRemote,
];

/** The GitHub page a text is on. Its links can start there, as in `../blob/main/README.md`. */
export const PageContext = createContext("");

const Body = memo(function Body({ text }: { text: string }) {
  const page = use(PageContext);
  return (
    <SourceContext value={text}>
      <Markdown
        skipHtml
        remarkPlugins={
          usePreferences().mathRenderingEnabled
            ? remotePlugins
            : remotePlugins.filter((plugin) => !Array.isArray(plugin) || plugin[0] !== remarkMath)
        }
        urlTransform={(url) =>
          page && /^(?:\/|\.\.\/)/.test(url) && URL.canParse(url, page) ? new URL(url, page).href : url
        }
        components={components}
      >
        {text}
      </Markdown>
    </SourceContext>
  );
});

/**
 * What someone wrote on a pull request or an issue, with the parts a reply in the chat has. It is
 * untrusted: nothing in it runs, and links open only when clicked. With `save` its tasks can be
 * ticked.
 */
export function RemoteMarkdown({
  text,
  className,
  save,
}: {
  text: string;
  className: string;
  /** Throws the reason when the text could not be changed. */
  save?: (text: string) => Promise<unknown>;
}) {
  const { call } = useWorkspace();
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [ticked, tick] = useState<{ from: string; text: string }>();
  const [refused, refuse] = useState("");
  const signed = useMemo(() => (src: string) => call("signedUpload", src), [call]);
  // The box answers at once. The text itself follows when the page is read again.
  const shown = ticked?.from === text ? ticked.text : text;
  async function toggle(at: number, done: boolean) {
    const next = setTask(text, at, done);
    if (next === undefined) return;
    refuse("");
    tick({ from: text, text: next });
    try {
      await save!(next);
    } catch (error) {
      tick(undefined);
      refuse(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <div className={"chat-agent remote-markdown " + className}>
      <div className="chat-markdown">
        <TickContext value={save ? { busy: shown !== text, toggle } : null}>
          <SignedContext value={signed}>
            <GalleryContext value={setGallery}>
              <Body text={shown} />
            </GalleryContext>
          </SignedContext>
        </TickContext>
      </div>
      {refused && <small role="alert">{refused}</small>}
      {gallery && <ImageViewer {...gallery} close={() => setGallery(null)} />}
    </div>
  );
}
