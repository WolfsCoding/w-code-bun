// The access levels and their wording follow T3 Code's ConnectAgentSurface.tsx. See NOTICE.md.
import { useEffect, useState } from "react";
import { Bot, Copy } from "@w-code/icons";
import { accessModes } from "@w-code/agents/access";
import type { OutsideAction, OutsideAgent, OutsideReply } from "@w-code/remote/types";
import { call, observeHost, runtime } from "../app/api";
import * as Effect from "effect/Effect";
import { callEffect } from "../app/transport";
import { onChanges } from "../app/subscriptions";
import { permissionModes } from "../chat/permissions";
import { Radio } from "../ui/Checkbox";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Switch } from "../ui/Switch";
import { Row } from "./Connections";
import "./guests.css";
import "./outsideAgents.css";

type Access = OutsideAgent["access"];
const levels: Record<Access, { label: string; description: string }> = {
  "read-only": {
    label: "Read only",
    description: "Read projects and threads. Cannot start, message or change anything.",
  },
  ...permissionModes,
};
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "medium" });

/** A sign-in can arrive at any time, and the host says when something changed. */
function useOutsideAgents() {
  const [state, setState] = useState<OutsideReply>({ agents: [], requests: [] });
  const [error, setError] = useState("");
  useEffect(
    () =>
      runtime.runCallback(
        onChanges(
          observeHost,
          callEffect("outsideAgents", { type: "list" }).pipe(
            Effect.map((reply) => setState(reply)),
            Effect.ignore,
          ),
        ),
      ),
    [],
  );
  async function act(action: OutsideAction) {
    setError("");
    try {
      setState(await call("outsideAgents", action));
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  return { ...state, error, act };
}

/** Asks about the oldest sign-in that waits. */
export function OutsideSignIn() {
  const { requests, error, act } = useOutsideAgents();
  const [request] = requests;
  return request ? <SignIn key={request.id} request={request} error={error} act={act} /> : null;
}
function SignIn({
  request: { id, name, code },
  error,
  act,
}: {
  request: OutsideReply["requests"][number];
  error: string;
  act: (action: OutsideAction) => void;
}) {
  const [access, setAccess] = useState<Access>("read-only");
  // It opens by itself, so a click or Enter meant for something else must not allow it.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), 700);
    return () => clearTimeout(timer);
  }, []);
  const deny = () => act({ type: "deny", id });
  return (
    <Modal
      label={"Connect " + name}
      className="guest-dialog outside-dialog"
      dismissable={false}
      close={deny}
    >
      <div>
        <h2>Connect {name}?</h2>
        <p>
          An agent on this computer that calls itself {name} wants to use your projects and threads. Only
          allow a sign-in you just started, and only when the page in your browser shows this code.
        </p>
        <output aria-label="Code">{code}</output>
        <fieldset>
          <legend>What it may do</legend>
          {(["read-only", ...accessModes] as const).map((level) => (
            <label key={level}>
              <Radio
                name="outside-access"
                checked={access === level}
                onChange={() => setAccess(level)}
              />
              <span>
                <strong>{levels[level].label}</strong>
                <p>{levels[level].description}</p>
              </span>
            </label>
          ))}
        </fieldset>
        <p>
          Beyond read only, it can start, message and stop threads, and none of them can run with more
          than the mode you pick.
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
      <DialogActions>
        <DialogButton data-initial-focus onClick={deny}>
          Deny
        </DialogButton>
        <DialogButton
          variant="primary"
          disabled={!armed}
          onClick={() => act({ type: "allow", id, access })}
        >
          Allow {levels[access].label}
        </DialogButton>
      </DialogActions>
    </Modal>
  );
}

function Command({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState<boolean>();
  return (
    <div className="outside-command">
      <div>
        <span>{label}</span>
        <button
          className="wc-action"
          aria-label={"Copy for " + label}
          onClick={() =>
            navigator.clipboard.writeText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          <Copy />
          <span aria-live="polite">
            {copied ? "Copied" : copied === false ? "Could not copy" : "Copy"}
          </span>
        </button>
      </div>
      <code>{text}</code>
    </div>
  );
}

/** Whether agents outside W Code may use it, how they connect, and who did. */
export function OutsideAgents() {
  const { url, agents, error, act } = useOutsideAgents();
  return (
    <section>
      <h2>Outside agents</h2>
      <div className="wc-rows">
        {error && (
          <p className="wc-hint wc-danger" role="alert">
            {error}
          </p>
        )}
        <Row
          title="Use W Code from other agents (MCP)"
          detail={
            url
              ? "Agents on this computer can ask to sign in. You allow each one here."
              : "Let Claude Code or Codex in a terminal read, start and message your threads. Only agents on this computer, and only the ones you allow."
          }
        >
          <Switch
            label="Use W Code from other agents (MCP)"
            checked={!!url}
            onChange={(on) => act({ type: "turn", on })}
          />
        </Row>
        {url && (
          <div className="wc-row wc-stack">
            <Command
              label="Claude Code"
              text={`claude mcp add --scope user --transport http wcode ${url}\nclaude mcp login wcode`}
            />
            <Command label="Codex" text={`codex mcp add wcode --url ${url}\ncodex mcp login wcode`} />
            <Command label="Other MCP clients" text={url} />
          </div>
        )}
        {agents.map((agent) => (
          <div className="wc-row" key={agent.id}>
            <div className="wc-machine">
              <Bot />
              <div>
                <strong>{agent.name}</strong>
                <p>
                  {levels[agent.access].label} · Last used {day(agent.seen)} · Until {day(agent.expires)}
                </p>
              </div>
            </div>
            <button
              className="wc-action wc-danger"
              aria-label={"Revoke " + agent.name}
              onClick={() => act({ type: "revoke", id: agent.id })}
            >
              Revoke
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
