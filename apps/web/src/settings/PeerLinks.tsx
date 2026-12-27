import { Select } from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
import { useEffect, useState } from "react";
import { Plus } from "@w-code/icons";
import type { Machine, Peer } from "@w-code/remote/types";
import { standardScopes } from "@w-code/remote/types";
import { call } from "../app/api";
import { Row } from "../connect/Connections";
import { ConfirmDialog, Modal, DialogActions, DialogButton } from "../ui/dialogs";
import { accessLabels } from "./AddEnvironment";

export function canLinkFrom(machine: Machine) {
  return (
    !machine.disabled &&
    machine.connected &&
    standardScopes.every((scope) => machine.scopes?.includes(scope))
  );
}

/** The remote directory alone resolves destinations. Never forward a local address or session. */
export function PeerLinks({ source, localId }: { source: Machine; localId?: string }) {
  const [peers, list] = useState<Peer[]>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [selected, pick] = useState<string[]>();
  const [forget, remove] = useState<Peer>();
  const [access, permit] = useState<keyof typeof accessLabels>("read");
  useEffect(() => {
    let live = true;
    call("peerLinks", source.id).then(
      (result) => {
        if (live) list(result);
      },
      (reason) => {
        if (live) fail(reason.message);
      },
    );
    return () => {
      live = false;
    };
  }, [source.id]);
  const links = peers?.filter((p) => p.access !== "off");
  const title = `Link ${source.label} to another machine`;
  async function save() {
    if (!selected || busy) return;
    wait(true);
    fail("");
    try {
      for (const id of selected) {
        list(await call("peerLinks", source.id, { id, access }));
        pick((rest) => rest?.filter((item) => item !== id));
      }
      pick(undefined);
    } catch (error) {
      fail((error as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <section>
      <h2>
        Linked environments · {source.label}
        {peers && (
          <button className="wc-add" onClick={() => pick([])}>
            <Plus />
            Link an environment
          </button>
        )}
      </h2>
      <div className="wc-rows">
        {error && !selected ? (
          <p role="alert">{error}</p>
        ) : !links ? (
          <p className="wc-hint">Loading linked environments…</p>
        ) : links.length ? (
          links.map((p) => (
            <Row
              key={p.id}
              title={p.label}
              detail={
                p.access !== "off" &&
                accessLabels[p.access] + " · " + (p.connected ? "Reachable" : "Not connected")
              }
            >
              <button className="wc-danger" onClick={() => remove(p)}>
                Forget
              </button>
            </Row>
          ))
        ) : (
          <Row
            title="No linked environments"
            detail={`Link a machine already paired with ${source.label}.`}
          />
        )}
      </div>
      {selected && (
        <Modal
          label={title}
          className="env-add"
          close={() => {
            if (!busy) pick(undefined);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="env-head">
              <h2>{title}</h2>
            </div>
            <p>
              {`Choose machines already paired with ${source.label}. A link reaches one machine and stops there.`}
            </p>
            <fieldset disabled={busy}>
              {!peers?.length && <p>{`Pair another environment on ${source.label} first.`}</p>}
              <div className="env-checks">
                {peers?.map((peer) => (
                  <label key={peer.id}>
                    <Checkbox
                      checked={selected.includes(peer.id)}
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [...selected, peer.id]
                            : selected.filter((id) => id !== peer.id),
                        )
                      }
                    />
                    {peer.label}
                    {peer.id === localId ? " · " + "This device" : ""}
                  </label>
                ))}
              </div>
              <label>
                Agent access
                <Select
                  label="Agent access"
                  value={access}
                  onChange={(value) => permit(value as keyof typeof accessLabels)}
                  options={Object.entries(accessLabels).map(([v, label]) => [v, label] as const)}
                />
              </label>
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <DialogActions>
              <DialogButton disabled={busy} onClick={() => pick(undefined)}>
                Cancel
              </DialogButton>
              <DialogButton type="submit" variant="primary" disabled={busy || !selected.length}>
                Link
              </DialogButton>
            </DialogActions>
          </form>
        </Modal>
      )}
      {forget && (
        <ConfirmDialog
          close={() => remove(undefined)}
          dialog={{
            title: `Forget ${forget.label}?`,
            description: `Agents on ${source.label} will lose access through this link.`,
            confirmLabel: "Forget",
            destructive: true,
            onConfirm: async () =>
              list(await call("peerLinks", source.id, { id: forget.id, access: "off" })),
          }}
        />
      )}
    </section>
  );
}
