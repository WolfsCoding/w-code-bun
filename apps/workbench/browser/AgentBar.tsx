import { Bot, Hand } from "lucide-react";
import type { ThreadBrowser } from "../../../packages/browser/types";
import { browser } from "./client";

/** What the agent does in this thread's browser, and the user's say in it. */
export function AgentBar({ thread, state }: { thread: string; state: ThreadBrowser }) {
  const { agent, ask, stopped } = state;
  const stop = (stopped: boolean) => browser.send({ type: "agent", thread, stopped });
  if (stopped)
    return (
      <div className="wb-agent popup" role="status">
        <Hand />
        <span className="fill">You stopped the agent. It can neither read nor use this browser.</span>
        <button onClick={() => stop(false)}>Let it continue</button>
      </div>
    );
  if (ask) {
    const answer = (allow: boolean, always = false) =>
      browser.send({ type: "answer", thread, id: ask.id, allow, always });
    return (
      <div
        className="wb-agent wb-ask popup"
        role="alertdialog"
        aria-label="The agent asks to use the browser"
      >
        <strong>Let the agent use this page?</strong>
        <p>{ask.action}</p>
        <small>{ask.site || "No page is open yet"}</small>
        <div className="row">
          <button onClick={() => answer(false)}>Deny</button>
          {ask.site && (
            <button data-tip="Until W Code closes" onClick={() => answer(true, true)}>
              Always on this site
            </button>
          )}
          <button className="primary" onClick={() => answer(true)}>
            Allow
          </button>
        </div>
      </div>
    );
  }
  if (!agent) return null;
  return (
    <div className="wb-agent popup" role="status">
      <Bot />
      <span className="fill clip">{agent}</span>
      <button onClick={() => stop(true)}>Stop</button>
    </div>
  );
}
