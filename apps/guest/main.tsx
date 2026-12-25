import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import { guestFileLimits } from "../../packages/remote/guestLimits";
import type { GuestThread } from "../../packages/remote/types";
import { reach } from "../mobile/src/core/net";

// A link holds its secret, and through a relay the computer's key after it. So does what is kept.
const [secret] = location.hash.slice(1).split(".");
const [, relayKey] = (location.hash.slice(1) || localStorage.getItem("guest") || "").split(".");
history.replaceState(null, "", location.pathname);
const url = location.origin + location.pathname.replace(/\/guest$/, "");
const net = reach({ url, relayKey }, { fetch, WebSocket });

class Ended extends Error {}
async function post<T>(path: string, body: object, token?: string): Promise<T> {
  // Writes a form as bytes, and names what separates its fields.
  const written = body instanceof FormData ? new Response(body) : Response.json(body);
  const response = await net.request({
    path: "/guest/" + path,
    headers: {
      "Content-Type": written.headers.get("content-type")!,
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: new Uint8Array(await written.arrayBuffer()),
  });
  const text = await response.text();
  if (response.status === 401) throw new Ended(text);
  if (response.status !== 200) throw Error(text || "That computer refused the request.");
  return JSON.parse(text);
}
// React can start the effect twice, and a link opens once.
let joining: Promise<string> | undefined;
/** The link's secret opens it once. This browser keeps the session it got for it. */
const session = () =>
  (joining ??= (async () => {
    const saved = localStorage.getItem("guest");
    if (!secret && saved) return saved.split(".")[0];
    if (!secret || (relayKey !== undefined && !/^[\w-]{43}$/.test(relayKey)))
      throw new Ended("Open the whole link you were sent.");
    const { token } = await post<{ token: string }>("join", { secret });
    localStorage.setItem("guest", relayKey ? token + "." + relayKey : token);
    return token;
  })());

function useThread() {
  const [thread, setThread] = useState<GuestThread>();
  const [token, setToken] = useState<string>();
  const [ended, end] = useState("");
  const [offline, setOffline] = useState(false);
  const ask = useRef(() => {});
  useEffect(() => {
    let timer: number | undefined;
    let live = true;
    let seen: string | undefined;
    async function next() {
      clearTimeout(timer);
      try {
        const token = await session();
        const reply = await post<GuestThread | { version: string }>("thread", { seen }, token);
        if (!live) return;
        seen = reply.version;
        setToken(token);
        setOffline(false);
        if ("messages" in reply) setThread(reply);
      } catch (error) {
        if (!live) return;
        if (error instanceof Ended) {
          localStorage.removeItem("guest");
          setThread(undefined);
          return end(error.message);
        }
        joining = undefined;
        setOffline(true);
      }
      // Through a relay every request is a connection of its own.
      timer = window.setTimeout(next, document.hidden ? 10_000 : relayKey ? 3000 : 1500);
    }
    ask.current = () => void next();
    const shown = () => !document.hidden && void next();
    document.addEventListener("visibilitychange", shown);
    void next();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, []);
  return { thread, token, ended, offline, refresh: () => ask.current() };
}

function Text({ text }: { text: string }) {
  return (
    <Markdown
      components={{
        a: ({ children, href }) => (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        ),
        // A picture would tell its server who reads this.
        img: ({ alt }) => <span>[{alt || "image"}]</span>,
      }}
    >
      {text}
    </Markdown>
  );
}

function Ask({
  send,
  waiting,
  mayAttach,
}: {
  send: (text: string, files: File[]) => Promise<void>;
  waiting: GuestThread["asked"];
  mayAttach: boolean;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  function add(picked: File[]) {
    const next = [...files, ...picked];
    if (next.length > guestFileLimits.count)
      return setProblem(`Attach up to ${guestFileLimits.count} files to one message.`);
    if (next.reduce((sum, file) => sum + file.size, 0) > guestFileLimits.message)
      return setProblem("Attach up to 10 MB to one message.");
    setProblem("");
    setFiles(next);
  }
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      await send(text, files);
      setText("");
      setFiles([]);
    } catch (error) {
      setProblem((error as Error).message);
    }
    setBusy(false);
  }
  return (
    <>
      {waiting.map((item, i) => (
        <div className="guest-waiting" key={i}>
          <small>Waits for the owner</small>
          {item.text}
          <div>
            {item.files.map((name, j) => (
              <span className="guest-file" key={j}>
                {name}
              </span>
            ))}
          </div>
        </div>
      ))}
      <form onSubmit={submit}>
        <textarea
          aria-label="Message"
          placeholder="Ask for something. The owner of this thread decides whether it is sent."
          maxLength={4000}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files];
            if (!mayAttach || !pasted.length) return;
            event.preventDefault();
            add(pasted);
          }}
        />
        {files.length > 0 && (
          <div>
            {files.map((file, i) => (
              <span className="guest-file" key={i}>
                {file.name}
                <button
                  type="button"
                  aria-label={"Remove " + file.name}
                  disabled={busy}
                  onClick={() => setFiles(files.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {problem && (
          <p role="alert" className="guest-problem">
            {problem}
          </p>
        )}
        <div className="guest-send">
          {mayAttach && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                aria-label="Files"
                onChange={(event) => {
                  add([...event.target.files!]);
                  event.target.value = "";
                }}
              />
              <button type="button" disabled={busy} onClick={() => picker.current!.click()}>
                Attach files
              </button>
            </>
          )}
          <button disabled={busy || (!text.trim() && !files.length)}>
            {busy ? "Sending…" : "Ask the owner"}
          </button>
        </div>
      </form>
    </>
  );
}

function Guest() {
  const { thread, token, ended, offline, refresh } = useThread();
  if (!thread)
    return (
      <div className="guest-ended" role="status">
        <img src="mark.svg" alt="" width="40" height="40" />
        <h1>{ended ? "This thread is not shared with you" : "Opening the thread…"}</h1>
        <p>{ended || (offline && "That computer does not answer. Trying again.")}</p>
      </div>
    );
  const until = new Date(thread.expires).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <>
      <header>
        <h1>{thread.title}</h1>
        <p role="status">
          {offline
            ? "That computer does not answer. Trying again."
            : `${thread.running ? "The agent is working" : "Shared with you to read"} · until ${until}`}
        </p>
      </header>
      <div className="guest-log">
        {thread.messages.map(({ role, text, progress, steps }, i) =>
          role === "user" ? (
            <div key={i} className="guest-user">
              {text}
            </div>
          ) : role === "error" ? (
            <div key={i} className="guest-steps">
              The agent stopped with an error.
            </div>
          ) : (
            <div key={i}>
              {!!steps && (
                <p className="guest-steps">
                  Used {steps} {steps === 1 ? "tool" : "tools"}
                </p>
              )}
              {progress?.map((item, j) => (
                <div key={j} className={item.steer ? "guest-user" : "guest-progress"}>
                  {item.steer ? item.text : <Text text={item.text} />}
                </div>
              ))}
              <Text text={text} />
            </div>
          ),
        )}
      </div>
      {thread.mayAsk && (
        <Ask
          waiting={thread.asked}
          mayAttach={thread.mayAttach}
          send={async (text, files) => {
            let body: object = { text };
            if (files.length) {
              const form = (body = new FormData());
              form.set("text", text);
              for (const file of files) form.append("file", file);
            }
            await post("message", body, token);
            refresh();
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Guest />);
