import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { EthernetPort, Laptop, Terminal, Trash2, Unplug } from "@w-code/icons";
import type { LocalServer } from "@w-code/browser/types";
import type { ConnectSnapshot } from "@w-code/connect/types";
import type { Machine, MachineAction, MachineReply } from "@w-code/remote/types";
import { call } from "../app/api";
import { TextField } from "../ui/TextField";
import { Row, type Context } from "./Connections";
import { LinkedThreads } from "./LinkedThreads";
import { MachinePorts } from "./Ports";
import "./access.css";

const kinds: Record<Machine["kind"], string> = {
  direct: "Paired",
  ssh: "SSH",
  wsl: "WSL",
  relay: "Relay",
};
const waits: Partial<Record<MachineAction["type"], string>> = {
  ssh: "Connecting over SSH. The first time, W Code copies itself there.",
  wsl: "Starting W Code in WSL. The first time, W Code copies itself there.",
  open: "Connecting…",
  servers: "Looking for dev servers…",
};

export function useMachines(desktop: boolean, tick?: unknown, available = true) {
  const revision = useRef(0);
  const running = useRef(false);
  const [data, setData] = useState<MachineReply>();
  const [error, setError] = useState("");
  const [wait, setWait] = useState("");
  /** A machine's address the browser would not open by itself. It holds a session. */
  const [blocked, setBlocked] = useState<string>();
  /** The last answer of each machine about its dev servers. */
  const [servers, setServers] = useState<Record<string, LocalServer[] | null>>({});
  async function act(action: MachineAction) {
    if (running.current) return false;
    running.current = true;
    revision.current++;
    // A tab only opens during the click. The other machine must not reach back into this page.
    const opens = action.type === "open" || action.type === "ssh" || action.type === "wsl";
    const tab = opens && !desktop ? window.open("about:blank") : null;
    if (tab) tab.opener = null;
    setWait(waits[action.type] ?? "Working…");
    setError("");
    setBlocked(undefined);
    try {
      const reply = await call("machines", action);
      setData(reply);
      const { servers } = reply;
      if (servers !== undefined && "id" in action)
        setServers((old) => ({ ...old, [action.id]: servers }));
      if (reply.url && tab) tab.location.replace(reply.url);
      else {
        tab?.close();
        setBlocked(reply.url);
      }
      return true;
    } catch (reason) {
      tab?.close();
      setError((reason as Error).message);
      return false;
    } finally {
      running.current = false;
      setWait("");
    }
  }
  useEffect(() => {
    if (!available || running.current) return;
    const id = ++revision.current;
    let live = true;
    call("machines", { type: "list" }).then(
      (reply) => live && id === revision.current && setData(reply),
      (reason) => live && id === revision.current && setError((reason as Error).message),
    );
    return () => {
      live = false;
    };
  }, [tick, available]);
  const notes = (
    <>
      {wait && (
        <p className="wc-hint" role="status">
          {wait}
        </p>
      )}
      {error && (
        <p className="wc-hint wc-danger" role="alert">
          {error}
        </p>
      )}
      {blocked && (
        <Row
          title="Open it in a browser"
          detail="This window cannot open another one. The link holds your access to that machine, so keep it private."
        >
          <button className="wc-action" onClick={() => navigator.clipboard.writeText(blocked)}>
            Copy link
          </button>
        </Row>
      )}
    </>
  );
  return { data, servers, act, busy: !!wait, notes, error, wait, clear: () => setError("") };
}

/** Other computers whose W Code this one uses. */
export function Machines({ tick, add }: { tick: ConnectSnapshot; add: () => void }) {
  const { data, servers, act, busy, notes } = useMachines(tick.desktop, tick);
  /** The machine whose dev servers are on show. One with forwarded ports always shows them. */
  const [listing, list] = useState<string>();
  const [removing, remove] = useState<string>();
  return (
    <section aria-busy={busy} inert={busy}>
      <h2>
        Other machines
        <button className="wc-add" onClick={add}>
          <Laptop />
          Add a machine
        </button>
      </h2>
      <div className="wc-rows">
        {notes}
        {data?.machines.map((machine) => {
          const { id, label, kind, target, connected } = machine;
          if (removing === id)
            return (
              <Row
                key={id}
                title={"Remove " + label + "?"}
                detail="Its projects and threads stay there. This computer needs a new code to come back."
              >
                <div className="wc-actions">
                  <button autoFocus onClick={() => remove(undefined)}>
                    Cancel
                  </button>
                  <button
                    className="wc-danger"
                    onClick={() => {
                      remove(undefined);
                      void act({ type: "forget", id });
                    }}
                  >
                    Remove
                  </button>
                </div>
              </Row>
            );
          const listed = listing === id && id in servers;
          const shown = listed || data.forwards.some((forward) => forward.machine === id);
          return (
            <Fragment key={id}>
              <div className="wc-row">
                <div className="wc-machine">
                  <i className={"wc-dot" + (connected ? " online" : "")} />
                  {kind === "direct" || kind === "relay" ? <Laptop /> : <Terminal />}
                  <div>
                    <strong>{label}</strong>
                    <p>
                      {kinds[kind]} · {target.replace(/^http:\/\/|#.*/g, "")}
                      {connected && " · Connected"}
                    </p>
                  </div>
                </div>
                <div className="wc-actions">
                  <button
                    className="wc-action"
                    aria-label={"Open " + label}
                    onClick={() => act({ type: "open", id })}
                  >
                    Open
                  </button>
                  <button
                    data-tip="Dev servers and ports"
                    aria-label={"Dev servers on " + label}
                    aria-expanded={listed}
                    onClick={async () => {
                      if (listed) list(undefined);
                      else if (await act({ type: "servers", id })) list(id);
                    }}
                  >
                    <EthernetPort />
                  </button>
                  {connected && (
                    <button
                      data-tip="Disconnect"
                      aria-label={"Disconnect " + label}
                      onClick={() => act({ type: "disconnect", id })}
                    >
                      <Unplug />
                    </button>
                  )}
                  <button data-tip="Remove" aria-label={"Remove " + label} onClick={() => remove(id)}>
                    <Trash2 />
                  </button>
                </div>
              </div>
              {!machine.disabled && machine.link && machine.link !== "off" && (
                <LinkedThreads machine={machine} />
              )}
              {shown && (
                <MachinePorts
                  machine={machine}
                  servers={listed ? servers[id] : undefined}
                  forwards={data.forwards}
                  act={act}
                />
              )}
            </Fragment>
          );
        })}
        {data && !data.machines.length && (
          <p className="wc-hint">Use the projects, threads and agents of another computer from here.</p>
        )}
      </div>
    </section>
  );
}

function Field({
  title,
  detail,
  placeholder,
  action,
  submit,
}: {
  title: string;
  detail: string;
  placeholder: string;
  action: string;
  submit: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <div className="wc-row wc-stack">
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          submit(value);
        }}
      >
        <TextField
          size="sm"
          aria-label={title}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button className="wc-primary" disabled={!value.trim()}>
          {action}
        </button>
      </form>
    </div>
  );
}

export function AddMachine({ data: { desktop }, go }: Context) {
  const { data, act, busy, notes } = useMachines(desktop);
  const connect = async (action: MachineAction) => {
    if (await act(action)) go("Environments");
  };
  return (
    <section aria-busy={busy} inert={busy}>
      <h2>Another machine</h2>
      <div className="wc-rows">
        {notes}
        <Field
          title="Pairing link"
          detail="On the other machine, choose Sharing & access → Pair a device, or run w-code pair."
          placeholder="http://studio:4780/pair#…"
          action="Pair"
          submit={(link) => connect({ type: "add", link })}
        />
        <Field
          title="SSH address"
          detail="Uses your SSH config and agent, and never asks for a password. The machine runs Linux or macOS and has Bun. W Code installs itself in ~/.w-code-bun there."
          placeholder="ada@studio"
          action="Connect"
          submit={(target) => connect({ type: "ssh", target })}
        />
        {data?.distros.map((distro) => (
          <Row
            key={distro}
            title={distro}
            detail="WSL on this computer. It has its own projects, threads and agent sign-ins, and needs Bun."
          >
            <button className="wc-primary" onClick={() => connect({ type: "wsl", distro })}>
              Connect
            </button>
          </Row>
        ))}
      </div>
    </section>
  );
}
