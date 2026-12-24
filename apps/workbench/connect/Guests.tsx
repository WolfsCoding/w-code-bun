import { useEffect, useState } from "react";
import { Eye, File as FileIcon } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import type { GuestAction, GuestFile, GuestLink, GuestReply } from "../../../packages/remote/types";
import { call, guestFile, hostChanges } from "../app/api";
import { Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { Row } from "./Connections";
import "./guests.css";

const until = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The guest links of this host. A guest can open one or ask for something at any time. */
function useGuests() {
  const [links, setLinks] = useState<GuestLink[]>([]);
  useEffect(() => {
    let live = true;
    const ask = () =>
      void call("guests", { type: "list" }).then(
        (reply) => live && setLinks(reply.links),
        () => {},
      );
    ask();
    hostChanges.addEventListener("change", ask);
    return () => {
      live = false;
      hostChanges.removeEventListener("change", ask);
    };
  }, []);
  const act = (action: GuestAction) => call("guests", action).then((reply) => setLinks(reply.links));
  return { links, act };
}

export function ShareThread({ thread, close }: { thread: Thread; close: () => void }) {
  const [hours, setHours] = useState("24");
  const [messages, setMessages] = useState(false);
  const [files, setFiles] = useState(false);
  const [urls, setUrls] = useState<GuestReply["urls"]>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  async function share() {
    setError("");
    try {
      const share = { thread: thread.id, hours: Number(hours), messages, files: messages && files };
      setUrls((await call("guests", { type: "share", ...share })).urls);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  const relayed = urls?.some(({ kind }) => kind === "relay");
  const copy = (url: string) =>
    navigator.clipboard.writeText(url).then(
      () => setCopied(url),
      () => setError("Could not copy the link. Select it instead."),
    );
  return (
    <Modal label="Share with a guest" className="guest-dialog" close={close}>
      <div>
        <h2>Share “{thread.title}”</h2>
        {urls ? (
          <>
            <p>
              Send this to one person. It opens in the first browser that uses it, and in no other.{" "}
              {!relayed
                ? "They have to be on a network that reaches this computer."
                : urls.length === 1
                  ? "It works from any network."
                  : "The relay link works from any network, the others only on one that reaches this computer."}
            </p>
            {relayed && (
              <p>
                The relay's server also sends the page that shows the thread, so use that link only with
                a relay you trust.
              </p>
            )}
            {urls.map(({ url, kind }) => (
              <output key={url}>
                {urls.length > 1 && (
                  <small>
                    {kind === "https"
                      ? "Tailscale HTTPS"
                      : kind === "tailnet"
                        ? "Tailscale"
                        : kind === "relay"
                          ? "Relay"
                          : "Local network"}
                  </small>
                )}
                {url}
              </output>
            ))}
          </>
        ) : (
          <>
            <p>
              One person can read this conversation in their browser, as it goes on. They see your
              messages and what the agent writes, whatever is in them. They do not see files, commands or
              their output. An earlier link to this thread stops working.
            </p>
            <label>
              <span>
                <strong>Ends after</strong>
              </span>
              <Select
                label="Ends after"
                value={hours}
                options={[
                  ["1", "1 hour"],
                  ["24", "24 hours"],
                  ["168", "7 days"],
                ]}
                onChange={setHours}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={messages}
                onChange={(event) => setMessages(event.target.checked)}
              />
              <span>
                <strong>Allow messages</strong>
                <p>They wait here for you. Nothing runs until you send it yourself.</p>
              </span>
            </label>
            {messages && (
              <label>
                <input
                  type="checkbox"
                  checked={files}
                  onChange={(event) => setFiles(event.target.checked)}
                />
                <span>
                  <strong>Allow files</strong>
                  <p>Up to 4 files and 10 MB with a message. They wait on this computer too.</p>
                </span>
              </label>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="wc-confirm-actions">
        <button onClick={close}>{urls ? "Done" : "Cancel"}</button>
        {urls?.map(({ url, kind }) => (
          <button key={url} className="wc-primary" onClick={() => copy(url)}>
            {copied === url ? "Copied" : urls.length > 1 ? "Copy " + new URL(url).hostname : "Copy link"}
          </button>
        ))}
        {!urls && (
          <button className="wc-primary" onClick={share}>
            Create link
          </button>
        )}
      </div>
    </Modal>
  );
}

const imageTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const typeOf = (name: string) => imageTypes[name.split(".").at(-1)!.toLowerCase()];
const sizeOf = (bytes: number) =>
  bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1024 / 1024).toFixed(1) + " MB";
const load = async ({ id, name }: GuestFile) =>
  new File([await guestFile(id)], name, { type: typeOf(name) ?? "" });

/** A file that waits, with its picture if it is one. */
function Waiting({ file }: { file: GuestFile }) {
  const [picture, show] = useState<string>();
  useEffect(() => {
    if (!typeOf(file.name)) return;
    let url: string | undefined;
    let live = true;
    void load(file).then(
      (loaded) => live && show((url = URL.createObjectURL(loaded))),
      () => {},
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.id]);
  return (
    <li>
      {picture ? <img src={picture} alt="" onError={() => show(undefined)} /> : <FileIcon />}
      <span>{file.name}</span>
      <small>{sizeOf(file.size)}</small>
    </li>
  );
}

/** Over the composer: that a guest reads along, and what they ask for. */
export function GuestBar({
  thread,
  use,
}: {
  thread: Thread;
  use?: (text: string, files: File[]) => void;
}) {
  const { links, act } = useGuests();
  const [problem, setProblem] = useState("");
  const link = links.find((link) => link.thread === thread.id);
  if (!link) return null;
  const done = (message: string) => void act({ type: "answer", id: link.id, message });
  async function take({ id, text, files = [] }: GuestLink["proposed"][number]) {
    setProblem("");
    try {
      const loaded = await Promise.all(files.map(load));
      use!(text, loaded);
      done(id);
    } catch (error) {
      setProblem((error as Error).message);
    }
  }
  return (
    <aside className="guest-bar" aria-label="Guest">
      <div>
        <Eye />
        <span>
          {link.joined ? "A guest can read this thread" : "The guest link was not opened yet"} · until{" "}
          {until(link.expires)}
        </span>
        <button onClick={() => void act({ type: "stop", id: link.id })}>Stop sharing</button>
      </div>
      {link.proposed.map((item) => (
        <section key={item.id} aria-label="Message from the guest">
          <strong>The guest asks</strong>
          {item.text && <p>{item.text}</p>}
          {item.files && (
            <ul>
              {item.files.map((file) => (
                <Waiting key={file.id} file={file} />
              ))}
            </ul>
          )}
          <div className="guest-choice">
            {use && <button onClick={() => void take(item)}>Put in composer</button>}
            <button onClick={() => done(item.id)}>Dismiss</button>
          </div>
        </section>
      ))}
      {problem && <p role="alert">{problem}</p>}
    </aside>
  );
}

/** Every guest link, to end one without looking for its thread. */
export function GuestLinks() {
  const { links, act } = useGuests();
  if (!links.length) return null;
  return (
    <section>
      <h2>Guests</h2>
      <div className="wc-rows">
        {links.map((link) => {
          const title = link.title || "A thread";
          return (
            <Row
              key={link.id}
              title={title}
              detail={`${link.joined ? "Opened" : "Not opened yet"} · ${
                link.files
                  ? "May ask for things and send files"
                  : link.messages
                    ? "May ask for things"
                    : "Reads only"
              } · until ${until(link.expires)}`}
            >
              <button
                className="wc-action wc-danger"
                aria-label={"Stop sharing " + title}
                onClick={() => void act({ type: "stop", id: link.id })}
              >
                Stop sharing
              </button>
            </Row>
          );
        })}
      </div>
    </section>
  );
}
