import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import type { GuestThread } from "../../packages/remote/types";

const secret = location.hash.slice(1);
history.replaceState(null, "", location.pathname);

class Ended extends Error {}
async function post<T>(path: string, body: object, token?: string): Promise<T> {
  const response = await fetch("/guest/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (response.status === 401) throw new Ended(await response.text());
  if (!response.ok) throw Error((await response.text()) || "That computer refused the request.");
  return response.json();
}
// React can start the effect twice, and a link opens once.
let joining: Promise<string> | undefined;
/** The link's secret opens it once. This browser keeps the session it got for it. */
const session = () =>
  (joining ??= (async () => {
    const saved = localStorage.getItem("guest");
    if (!secret && saved) return saved;
    if (!secret) throw new Ended("Open the whole link you were sent.");
    const { token } = await post<{ token: string }>("join", { secret });
    localStorage.setItem("guest", token);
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
      timer = window.setTimeout(next, document.hidden ? 10_000 : 1500);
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

function Ask({ send, waiting }: { send: (text: string) => Promise<void>; waiting: string[] }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      await send(text);
      setText("");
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
          {item}
        </div>
      ))}
      <form onSubmit={submit}>
        <textarea
          aria-label="Message"
          placeholder="Ask for something. The owner of this thread decides whether it is sent."
          maxLength={4000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {problem && (
          <p role="alert" className="guest-problem">
            {problem}
          </p>
        )}
        <button disabled={busy || !text.trim()}>Ask the owner</button>
      </form>
    </>
  );
}

function Guest() {
  const { thread, token, ended, offline, refresh } = useThread();
  if (!thread)
    return (
      <div className="guest-ended" role="status">
        <img src="/mark.svg" alt="" width="40" height="40" />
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
          send={async (text) => {
            await post("message", { text }, token);
            refresh();
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Guest />);
