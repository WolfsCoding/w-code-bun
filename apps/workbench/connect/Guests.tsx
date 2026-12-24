import { useEffect, useState } from "react";
import { Eye } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import type { GuestAction, GuestLink, GuestReply } from "../../../packages/remote/types";
import { call, hostChanges } from "../app/api";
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
  const [urls, setUrls] = useState<GuestReply["urls"]>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  async function share() {
    setError("");
    try {
      const share = { thread: thread.id, hours: Number(hours), messages };
      setUrls((await call("guests", { type: "share", ...share })).urls);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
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
              Send this to one person. It opens in the first browser that uses it, and in no other. They
              have to be on a network that reaches this computer.
            </p>
            {urls.map(({ url, kind }) => (
              <output key={url}>
                {urls.length > 1 && (
                  <small>
                    {kind === "https"
                      ? "Tailscale HTTPS"
                      : kind === "tailnet"
                        ? "Tailscale"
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

/** Over the composer: that a guest reads along, and what they ask for. */
export function GuestBar({ thread, use }: { thread: Thread; use?: (text: string) => void }) {
  const { links, act } = useGuests();
  const link = links.find((link) => link.thread === thread.id);
  if (!link) return null;
  const done = (message: string) => void act({ type: "answer", id: link.id, message });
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
      {link.proposed.map(({ id, text }) => (
        <section key={id} aria-label="Message from the guest">
          <strong>The guest asks</strong>
          <p>{text}</p>
          <div className="guest-choice">
            {use && (
              <button
                onClick={() => {
                  use(text);
                  done(id);
                }}
              >
                Put in composer
              </button>
            )}
            <button onClick={() => done(id)}>Dismiss</button>
          </div>
        </section>
      ))}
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
                link.messages ? "May ask for things" : "Reads only"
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
