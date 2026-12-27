import { Select, SuggestInput } from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
// Adapted from T3 Code's AddEnvironmentDialog and LinkedEnvironmentsSettings. See licenses/t3code.txt.
import { useEffect, useState } from "react";
import { Server, Terminal, X } from "@w-code/icons";
import type { Machine } from "@w-code/remote/types";
import { call } from "../app/api";
import { Modal, DialogActions, DialogButton } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { t } from "../i18n";
import type { useMachines } from "../connect/Machines";

export type Directory = ReturnType<typeof useMachines>;
export type Adding = { route?: Machine; link?: string[]; label?: string };
export const accessLabels = { read: "Read only", write: "Supervised", full: "Full access" } as const;

export function pairingFields(text: string) {
  try {
    const url = new URL(text.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    const token = url.hash.slice(1) || url.searchParams.get("code");
    if (token)
      return {
        host: url.origin + url.pathname.replace(/(?:\/pair)?\/?$/, ""),
        code: decodeURIComponent(token),
      };
  } catch {}
}

export function AddEnvironmentDialog({
  adding,
  directory,
  desktop,
  close,
}: {
  adding: Adding;
  directory: Directory;
  desktop: boolean;
  close: () => void;
}) {
  const { act, busy, error, wait, data } = directory;
  const { route, link } = adding;
  const linking = !!link;
  const [picked, pick] = useState(link ?? []);
  const [permission, permit] = useState<keyof typeof accessLabels>("read");
  const [reverse, back] = useState(false);
  const [paired, pair] = useState<string>();
  const [ssh, mode] = useState(false);
  const [hosts, list] = useState<string[]>([]);
  const [host, setHost] = useState("");
  const [code, setCode] = useState("");
  const [alias, setAlias] = useState("");
  const [user, setUser] = useState("");
  const [port, setPort] = useState("");
  const [failure, fail] = useState("");
  const saved = data?.machines.filter((m) => !m.disabled) ?? [];
  useEffect(() => {
    if (ssh)
      void call("machines", { type: "hosts" }).then(
        (reply) => list(reply.hosts ?? []),
        () => list([]),
      );
  }, [ssh]);
  const selected = picked.length === 1 ? saved.find((m) => m.id === picked[0]) : undefined;
  useEffect(() => {
    let live = true;
    pair(undefined);
    back(false);
    if (selected?.scopes?.includes("manageAccess") && data?.localId)
      void call("peerLinks", selected.id).then(
        (peers) => {
          if (live && peers.some((p) => p.id === data.localId)) pair(selected.id);
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [selected?.id, data?.localId]);
  function paste(value: string, change: (text: string) => void) {
    const pair = pairingFields(value);
    if (pair) {
      setHost(pair.host);
      setCode(pair.code);
    } else change(value);
  }
  async function submit() {
    fail("");
    if (linking && picked.length) {
      for (const id of picked) {
        if (!(await act({ type: "settings", id, patch: { link: permission } }))) return;
        if (reverse && id === paired && data?.localId) {
          try {
            await call("peerLinks", id, { id: data.localId, access: permission });
          } catch (reason) {
            fail(
              t("The outgoing link was saved. The return link failed.") +
                " " +
                (reason as Error).message,
            );
            return;
          }
        }
        pick((old) => old.filter((item) => item !== id));
      }
    } else if (ssh) {
      const target = (user.trim() ? user.trim() + "@" : "") + alias.trim() + (port ? ":" + port : "");
      if (!(await act({ type: "ssh", target, expected: route?.id }))) return;
    } else {
      const address = host.trim().replace(/\/+$/, "");
      const base = address.includes("://") ? address : "https://" + address;
      if (!URL.canParse(base)) return fail(t("Enter a valid host."));
      const url = new URL(base);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash)
        return fail(t("Use an HTTP or HTTPS address without credentials."));
      if (
        !(await act({
          type: "add",
          link: base + "/pair#" + encodeURIComponent(code.trim()),
          expected: route?.id,
          ...(linking && { access: permission }),
        }))
      )
        return;
    }
    close();
  }
  const action = linking ? t("Link") : route ? t("Add route") : t("Add environment");
  const title = linking
    ? t("Link an environment")
    : route
      ? t("Add a route to {name}", { name: route.label })
      : adding.label
        ? t("Connect to {name}", { name: adding.label })
        : t("Add Environment");
  return (
    <Modal
      label={title}
      close={() => {
        if (!busy) close();
      }}
      className="env-add"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="env-head">
          <h2>{title}</h2>
          <button disabled={busy} type="button" aria-label={t("Close")} onClick={close}>
            <X />
          </button>
        </div>
        <p>
          {linking
            ? t("Let agents here work on another machine. A link reaches one machine and stops there.")
            : route
              ? t(
                  "Pair this machine again over another address, such as its Tailscale name. It joins the existing routes instead of adding a second machine.",
                )
              : t("Pair another environment to this client.")}
        </p>
        <fieldset disabled={busy}>
          {linking && saved.length > 0 && (
            <div className="env-checks">
              {saved.map((m) => (
                <label key={m.id}>
                  <Checkbox
                    checked={picked.includes(m.id)}
                    onChange={(e) =>
                      pick(e.target.checked ? [...picked, m.id] : picked.filter((id) => id !== m.id))
                    }
                  />
                  {m.label}
                </label>
              ))}
            </div>
          )}
          {!linking && desktop && (
            <div className="env-modes">
              <button type="button" aria-pressed={!ssh} onClick={() => mode(false)}>
                <Server />
                {t("Remote link")}
                <p>{t("Enter a backend host and pairing code.")}</p>
              </button>
              <button type="button" aria-pressed={ssh} onClick={() => mode(true)}>
                <Terminal />
                SSH<p>{t("Use local SSH config, agent, and tunnels for the backend.")}</p>
              </button>
            </div>
          )}
          {ssh ? (
            <>
              <label>
                {t("SSH host or alias")}
                <SuggestInput
                  autoFocus
                  required
                  label={t("SSH host or alias")}
                  suggestions={hosts}
                  placeholder={t("Search hosts or type devbox")}
                  value={alias}
                  onValue={setAlias}
                />
              </label>
              <div className="env-modes">
                <label>
                  {t("Username")}
                  <TextField placeholder="root" value={user} onChange={(e) => setUser(e.target.value)} />
                </label>
                <label>
                  {t("Port")}
                  <TextField
                    placeholder="22"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                  />
                </label>
              </div>
              <p>
                {t(
                  "W Code uses your SSH agent and installs itself in ~/.w-code-bun on the host. Linux or macOS with Bun is required.",
                )}
              </p>
            </>
          ) : (
            !picked.length && (
              <>
                <label>
                  {linking ? t("Address") : t("Host")}
                  <TextField
                    data-initial-focus
                    required
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="backend.example.com"
                    value={host}
                    onChange={(e) => paste(e.target.value, setHost)}
                  />
                </label>
                <label>
                  {t("Pairing code")}
                  <TextField
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("PAIRCODE")}
                    value={code}
                    onChange={(e) => paste(e.target.value, setCode)}
                  />
                </label>
                <p>{t("Paste a full pairing URL here to fill both fields automatically.")}</p>
                {linking && (
                  <p>
                    {t(
                      "Pairing also saves this machine as an environment on this device. The access level below applies to agents using the link.",
                    )}
                  </p>
                )}
              </>
            )
          )}
          {linking && (
            <>
              <label>
                {t("Agent access")}
                <Select
                  label={t("Agent access")}
                  value={permission}
                  onChange={(value) => permit(value as keyof typeof accessLabels)}
                  options={Object.entries(accessLabels).map(([v, label]) => [v, t(label)] as const)}
                />
              </label>
              <p>
                {permission === "read"
                  ? t("Read projects and threads. Cannot start, message or change anything.")
                  : permission === "write"
                    ? t("Start and message supervised threads.")
                    : t("Agents can run commands and change files with full access.")}
              </p>
            </>
          )}
          {selected && selected.id === paired && (
            <div className="env-checks">
              <label>
                <Checkbox checked={reverse} onChange={(e) => back(e.target.checked)} />
                {t("Also link {name} back to this device", { name: selected.label })}
              </label>
            </div>
          )}
          {!linking &&
            !route &&
            desktop &&
            data?.distros.map((distro) => (
              <DialogButton
                key={distro}
                type="button"
                onClick={async () => {
                  if (await act({ type: "wsl", distro })) close();
                }}
              >
                WSL · {distro}
              </DialogButton>
            ))}
        </fieldset>
        {wait && <p role="status">{wait}</p>}
        {(failure || error) && <p role="alert">{failure || error}</p>}
        <DialogActions>
          <DialogButton type="button" disabled={busy} onClick={close}>
            {t("Cancel")}
          </DialogButton>
          <DialogButton
            variant="primary"
            type="submit"
            disabled={busy || (ssh ? !alias.trim() : !picked.length && (!host.trim() || !code.trim()))}
          >
            {busy ? t("Connecting…") : action}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
