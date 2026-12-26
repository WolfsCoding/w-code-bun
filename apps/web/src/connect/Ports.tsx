import { useState } from "react";
import { Copy, ExternalLink, X } from "@w-code/icons";
import type { LocalServer } from "@w-code/browser/types";
import type { Forward, Machine, MachineAction } from "@w-code/remote/types";
import { TextField } from "../ui/TextField";
import { Row } from "./Connections";
import "./ports.css";

/** A machine's dev servers, and its ports that this computer has as its own. */
export function MachinePorts({
  machine: { id, label, kind },
  servers,
  forwards,
  act,
}: {
  machine: Machine;
  /** Undefined until the machine was asked, and null when it does not share them. */
  servers?: LocalServer[] | null;
  forwards: Forward[];
  act: (action: MachineAction) => Promise<boolean>;
}) {
  const [typed, type] = useState("");
  const port = /^\s*\d{1,5}\s*$/.test(typed) ? Number(typed) : 0;
  const open = forwards.filter((forward) => forward.machine === id);
  const others = servers?.filter((server) => !open.some((forward) => forward.port === server.port));
  const titleOf = (port: number) =>
    servers?.find((server) => server.port === port)?.title ?? `Port ${port}`;
  return (
    <div className="wc-ports" role="group" aria-label={"Dev servers on " + label}>
      {open.map(({ port, local }) => {
        const address = "localhost:" + local;
        return (
          <Row
            key={port}
            title={titleOf(port)}
            detail={`${address} here${local === port ? "" : `, port ${port} there`}`}
          >
            <div className="wc-actions">
              <a className="wc-action" href={`http://${address}/`} target="_blank" rel="noreferrer">
                <ExternalLink />
                Open
              </a>
              <button
                data-tip="Copy address"
                aria-label={"Copy " + address}
                onClick={() => void navigator.clipboard.writeText(`http://${address}/`).catch(() => {})}
              >
                <Copy />
              </button>
              <button
                data-tip="Stop forwarding"
                aria-label={"Stop forwarding port " + port}
                onClick={() => act({ type: "stopForward", id, port })}
              >
                <X />
              </button>
            </div>
          </Row>
        );
      })}
      {servers === null &&
        (kind === "ssh" || kind === "wsl" ? (
          <Row
            title="Dev servers are not shared"
            detail={`Turning this on lets every device paired with ${label} use its built-in browser and reach its local ports.`}
          >
            <button className="wc-action" onClick={() => act({ type: "shareServers", id })}>
              Turn on there
            </button>
          </Row>
        ) : (
          <p className="wc-hint">
            {label} does not share its dev servers. Turn on Dev servers there, under W Connect → Sharing
            & access, or run w-code network dev-servers on.
          </p>
        ))}
      {others?.map(({ port, title }) => (
        <Row key={port} title={title} detail={`Port ${port} on ${label}`}>
          <button
            className="wc-action"
            aria-label={"Forward port " + port}
            onClick={() => act({ type: "forward", id, port })}
          >
            Forward
          </button>
        </Row>
      ))}
      {servers && (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (await act({ type: "forward", id, port })) type("");
          }}
        >
          <TextField
            size="sm"
            inputMode="numeric"
            aria-label={"Port on " + label}
            placeholder={others?.length ? "Another port" : "Port, such as 3000"}
            autoComplete="off"
            value={typed}
            onChange={(event) => type(event.target.value)}
          />
          <button className="wc-action" disabled={port < 1 || port > 65535}>
            Forward
          </button>
        </form>
      )}
    </div>
  );
}
