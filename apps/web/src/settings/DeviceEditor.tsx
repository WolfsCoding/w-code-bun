import { useEffect, useRef, useState } from "react";
import { X } from "@w-code/icons";
import {
  sourceProblem,
  validIdentity,
  validMachineName,
  validMachineTarget,
  type CloudSource,
  type DeviceMachine,
  type SourceDraft,
  type SourceIdentity,
} from "@w-code/devices";
import { applyTo, matches, request, type Environment } from "./deviceRequests";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { Modal, DialogActions, DialogButton } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

export type Editing =
  { kind: "ssh"; source?: DeviceMachine } | { kind: "expo" | "simlock"; source?: CloudSource };
type Props = {
  editing: Editing;
  machines: DeviceMachine[];
  sources: CloudSource[];
  gateway: string;
  members: Environment[];
  close: () => void;
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function DeviceEditor(props: Props) {
  const { editing, close, machines, sources, members } = props;
  const ssh = editing.kind === "ssh",
    expo = editing.kind === "expo";
  const original = editing.source;
  const removed = original && !(ssh ? machines : sources).some((item) => item.id === original.id);
  const title = t(
    ssh
      ? original
        ? "Edit device host"
        : "Add device host"
      : expo
        ? original
          ? "Edit Expo host"
          : "Add Expo host"
        : original
          ? "Edit Simlock host"
          : "Add Simlock host",
  );
  const [name, rename] = useState(
    original?.name ?? (ssh ? "" : expo ? t("Expo Simulators") : "Simlock"),
  );
  const [host, port] = ssh ? (original?.id.split(":") ?? []) : [];
  const [target, setTarget] = useState(host ?? "");
  const [number, setNumber] = useState(port ?? "");
  const [file, setFile] = useState(ssh ? (editing.source?.identityFile ?? "") : "");
  const id = target.trim() + (number ? ":" + Number(number) : "");
  const identityFile = file.trim() || undefined;
  const [draft, setDraft] = useState<SourceDraft>(() =>
    !ssh && editing.source
      ? editing.source
      : expo
        ? { name, kind: "expo", maxConcurrentSessions: 2, maxSessionMinutes: 30, idleMinutes: 10 }
        : { name, kind: "simlock", gatewayUrl: props.gateway, maxLeaseMinutes: 60, maxLeases: 2 },
  );
  const next = { ...draft, name: name.trim() };
  const [tokens, setTokens] = useState<Record<string, string | undefined>>({});
  const [identities, identify] = useState<Record<string, string>>({});
  const holder = (member: Environment) => original && member.sources.find((s) => matches(s, original));
  const primary = members.find(holder) ?? members[0];
  const token = tokens[primary.id];

  const [busy, saving] = useState(false);
  const [problem, report] = useState("");
  const [checking, wait] = useState(false);
  const [failure, failed] = useState("");
  const [result, show] = useState("");
  const [apps, setApps] = useState<SourceIdentity["apps"]>([]);
  const latest = useRef(0);
  const [newId] = useState(() => "cloud:" + crypto.randomUUID());
  const address = next.kind === "simlock" ? next.gatewayUrl.trim() : "";
  const invalid = ssh
    ? !validMachineTarget(id) || !validIdentity(identityFile) || (target.includes(":") && !!number)
      ? t("Type an SSH address, such as ada@studio.")
      : machines.some((m) => m.id === id && id !== original?.id)
        ? t("This machine is in the list already.")
        : undefined
    : sourceProblem(next);
  const valid = !invalid && (ssh ? validMachineName(name.trim()) : true);
  function reset() {
    latest.current++;
    wait(false);
    failed("");
    show("");
    setApps([]);
  }
  async function check() {
    reset();
    const run = latest.current;
    wait(true);
    try {
      if (ssh) {
        const lines: string[] = [];
        await applyTo(members, async (member) => {
          const response = await request(member.id, "checkDeviceMachine", id, identityFile);
          lines.push((members.length > 1 ? member.label + ": " : "") + response);
        });
        const text = lines.join("\n");
        if (run === latest.current) show(text);
      } else {
        const account = await request(primary.id, "checkDeviceSource", next, holder(primary)?.id, token);
        if (run !== latest.current) return;
        setApps(account.apps ?? []);
        show(
          t(
            expo
              ? account.via === "env"
                ? "Signed in as {account} with EXPO_TOKEN on the server."
                : account.via === "eas-login"
                  ? "Signed in as {account} with the server's eas login."
                  : "Signed in as {account} with the access token saved here."
              : account.via === "env"
                ? "Using this machine's agent-device token ({account})."
                : "Accepted as {account}.",
            { account: account.signedInAs },
          ),
        );
      }
    } catch (error) {
      if (run === latest.current) failed(message(error));
    } finally {
      if (run === latest.current) wait(false);
    }
  }
  useEffect(() => {
    if (ssh) return;
    if (expo) {
      void check();
      return;
    }
  }, []);
  useEffect(() => {
    if (ssh || expo || invalid) return;
    let live = true;
    identify({});
    const timeout = setTimeout(() => {
      for (const member of members) {
        void request(member.id, "checkDeviceSource", next, holder(member)?.id, tokens[member.id])
          .then(
            (account) =>
              t(
                account.via === "env"
                  ? "Using this machine's agent-device token ({account})."
                  : "Accepted as {account}.",
                { account: account.signedInAs },
              ),
            (error) => message(error),
          )
          .then((text) => {
            if (live) identify((old) => ({ ...old, [member.id]: text }));
          });
      }
    }, 450);
    return () => {
      live = false;
      clearTimeout(timeout);
    };
  }, [address, tokens, invalid]);
  async function submit() {
    if (!valid || busy || removed || (ssh && checking)) return;
    saving(true);
    report("");
    try {
      if (ssh) {
        const machine = { id, name: name.trim(), ...(identityFile && { identityFile }) };
        await applyTo(members, (member) => {
          const previous = member.settings.deviceMachines;
          const found = previous.find((m) => m.id === (original?.id ?? machine.id));
          return member.write({
            deviceMachines: found
              ? previous.map((m) => (m === found ? machine : m))
              : [...previous, machine],
          });
        });
      } else
        await applyTo(members, async (member) => {
          const current = holder(member);
          const result = await request(
            member.id,
            "saveDeviceSource",
            next,
            current?.id,
            expo ? token : tokens[member.id],
            current ? undefined : (original?.id ?? newId),
          );
          member.update(result);
        });
      close();
    } catch (error) {
      report(message(error));
      saving(false);
    }
  }
  function limit(
    label: string,
    key: "maxLeases" | "maxLeaseMinutes" | "maxSessionMinutes" | "maxConcurrentSessions" | "idleMinutes",
    min: number,
    max: number,
    value: number,
  ) {
    return (
      <label>
        {t(label)}
        <TextField
          type="number"
          value={Number.isNaN(value) ? "" : value}
          min={min}
          max={max}
          required
          onChange={(event) => setDraft({ ...draft, [key]: event.target.valueAsNumber })}
        />
      </label>
    );
  }
  const accessCheck = (
    <div className="device-check">
      <div className="row">
        <p className="fill" role="status">
          {ssh
            ? checking
              ? t("Checking environments…")
              : failure
                ? t("1 of 1 failed")
                : result
                  ? t("Connection checks passed")
                  : t("Check access before saving")
            : checking
              ? t("Checking the Expo account…")
              : failure || result || t("Check the Expo account before choosing a project.")}
        </p>
        <Button
          variant="outline"
          disabled={checking || (ssh ? !!invalid : !!sourceProblem(next))}
          onClick={() => void check()}
        >
          {ssh ? t("Test connection") : t("Check account")}
        </Button>
      </div>
      {ssh && (failure || result || checking) && (
        <div>
          <p className="row">
            {members.length === 1 ? primary.label : t("Environments")}
            <span className="fill" />
            {checking
              ? t("Checking…")
              : failure
                ? t("Failed")
                : result === "Already available locally"
                  ? t(result)
                  : t("Connected")}
          </p>
          {failure ? (
            <details>
              <summary>{t("Show error")}</summary>
              <p>{failure}</p>
            </details>
          ) : (
            <p>{result}</p>
          )}
        </div>
      )}
    </div>
  );
  function credential(member: Environment) {
    const token = tokens[member.id];
    const stored = holder(member)?.hasToken && token === undefined;
    const enter = (value?: string) => {
      reset();
      setTokens((old) => ({ ...old, [member.id]: value }));
    };
    const tokenLabel = expo
      ? t("Expo access token")
      : t("Agent token") + (members.length > 1 ? " · " + member.label : "");
    const key = "device-token-" + member.id;
    return (
      <div key={member.id} className="device-token">
        <label htmlFor={key}>{tokenLabel}</label>
        <div className="row">
          <TextField
            id={key}
            type="password"
            autoComplete="new-password"
            value={token ?? ""}
            maxLength={4096}
            placeholder={stored ? t("Configured") : t("Optional")}
            onChange={(e) => enter(e.target.value || undefined)}
          />
          {(stored || token) && (
            <Button
              aria-label={expo ? t("Clear access token") : t("Clear agent token")}
              variant="ghost"
              size="icon-sm"
              onClick={() => enter("")}
            >
              <X />
            </Button>
          )}
        </div>
        {!expo && !invalid && <p role="status">{identities[member.id] ?? t("Checking…")}</p>}
      </div>
    );
  }
  return (
    <Modal
      label={title}
      className="device-editor"
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header>
          <div className="row">
            <h2 className="fill">{title}</h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("Close")}
              disabled={busy}
              onClick={close}
            >
              <X />
            </Button>
          </div>
          <p>
            {t(
              ssh
                ? "Connect from " +
                    members.map((m) => m.label).join(", ") +
                    ". Hosts on the same machine are skipped."
                : expo
                  ? "The environment's server signs in to Expo and starts the sessions. Without a token here it uses EXPO_TOKEN, then its eas login."
                  : "The environment's server leases devices from your Simlock gateway and releases them when they close.",
            )}
          </p>
        </header>
        <fieldset disabled={busy} className="scroll">
          <label>
            {t("Name")}
            <TextField
              data-initial-focus
              required
              value={name}
              maxLength={ssh ? 40 : 80}
              placeholder={ssh ? "Mac mini" : undefined}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          {ssh ? (
            <>
              <label>
                {t("SSH target")}
                <TextField
                  required
                  dir="ltr"
                  value={target}
                  placeholder={t("user@host or SSH alias")}
                  onChange={(e) => {
                    reset();
                    setTarget(e.target.value);
                  }}
                />
              </label>
              <details open={!!port || !!editing.source?.identityFile || undefined}>
                <summary>{t("SSH options")}</summary>
                <div className="device-grid ssh">
                  <label>
                    {t("Identity file")}
                    <TextField
                      dir="ltr"
                      value={file}
                      placeholder={t("SSH config default")}
                      onChange={(e) => {
                        reset();
                        setFile(e.target.value);
                      }}
                    />
                  </label>
                  <label>
                    {t("Port")}
                    <TextField
                      type="number"
                      min={1}
                      max={65535}
                      value={number}
                      placeholder={t("Default")}
                      onChange={(e) => {
                        reset();
                        setNumber(e.target.value);
                      }}
                    />
                  </label>
                </div>
                <p>{t("Optional. Resolved separately on each environment.")}</p>
              </details>
              {accessCheck}
            </>
          ) : (
            <>
              {draft.kind === "simlock" && (
                <label>
                  {t("Gateway URL")}
                  <TextField
                    type="url"
                    required
                    placeholder="https://gateway.example.ts.net:4700"
                    value={draft.gatewayUrl}
                    onChange={(e) => {
                      reset();
                      setDraft({ ...draft, gatewayUrl: e.target.value });
                    }}
                  />
                </label>
              )}
              {expo ? credential(primary) : members.map(credential)}
              {draft.kind === "expo" ? (
                <>
                  {accessCheck}
                  <div className="device-project">
                    <span>{t("Expo project")}</span>
                    <Select
                      label={t("Expo project")}
                      value={draft.appId ?? ""}
                      options={[
                        ["", t("From the thread's project")],
                        ...(draft.appId && !apps?.some((app) => app.id === draft.appId)
                          ? [[draft.appId, draft.appId] as const]
                          : []),
                        ...(apps ?? []).map((app) => [app.id, app.fullName] as const),
                      ]}
                      onChange={(value) => setDraft({ ...draft, appId: value || undefined })}
                    />
                    <p>
                      {t(
                        "Sessions bill the project's Expo account. \"From the thread's project\" reads extra.eas.projectId from the project's app config.",
                      )}
                    </p>
                  </div>
                  <div className="device-grid">
                    {limit(
                      "Sessions at once",
                      "maxConcurrentSessions",
                      1,
                      20,
                      draft.maxConcurrentSessions,
                    )}
                    {limit("Session minutes", "maxSessionMinutes", 1, 115, draft.maxSessionMinutes)}
                    {limit("Idle minutes", "idleMinutes", 1, 60, draft.idleMinutes)}
                  </div>
                  <p>
                    {t(
                      "Expo Simulators needs a paid Expo account. A session runs for up to 115 minutes and stops early when it is idle for the idle minutes, so idle minutes must be less than session minutes.",
                    )}{" "}
                    {original && t("Saving restarts this host and stops its running sessions.")}
                  </p>
                </>
              ) : (
                <>
                  <p>
                    {t(
                      "Leases, drives, and streams devices. Create one with simlock --gateway token create --role agent, or leave it blank to add it later. A blank token uses the machine's AGENT_DEVICE_DAEMON_AUTH_TOKEN when its AGENT_DEVICE_DAEMON_BASE_URL is this gateway.",
                    )}
                  </p>
                  <div className="device-grid">
                    {limit("Devices at once", "maxLeases", 1, 20, draft.maxLeases)}
                    {limit("Lease minutes", "maxLeaseMinutes", 5, 240, draft.maxLeaseMinutes)}
                  </div>
                  <p>
                    {t("A lease ends after the lease minutes even while in use.")}{" "}
                    {original && t("Saving restarts this host, which releases its devices.")}
                  </p>
                </>
              )}
            </>
          )}
          {invalid && (ssh ? target : expo || address) && <p role="alert">{t(invalid)}</p>}
          {removed && <p role="alert">{t("This device host no longer exists.")}</p>}
          {problem && <p role="alert">{problem}</p>}
        </fieldset>
        <DialogActions busy={busy}>
          <DialogButton variant="ghost" disabled={busy} onClick={close}>
            {t("Cancel")}
          </DialogButton>
          <DialogButton
            type="submit"
            variant="primary"
            disabled={!valid || busy || !!removed || (ssh && checking)}
          >
            {t("Save host")}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
