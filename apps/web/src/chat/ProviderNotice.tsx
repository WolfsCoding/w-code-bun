import { useState } from "react";
import { CircleAlert } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import { checkAccounts, findAccount, useProjectAccounts } from "../agents/accounts";
import { readCli, useCliInfo } from "../agents/cliHealth";
import { cliNeed, failedAt } from "../agents/cliNeed";
import { CliDialog } from "../settings/CliDialog";
import { Banner } from "./Banner";
import { forgetModels } from "./useModels";
import "../settings/mcp.css";
import "../settings/providers.css";

/** Dismissed until the app starts again, in every thread. */
const dismissed = new Set<string>();

/** Why the thread's agent cannot work, with the button that fixes it. */
export function ProviderNotice({
  thread,
  trouble,
  allowed,
  openSettings,
  pickAgent,
}: {
  thread: Thread;
  /** Why no message can be sent. */
  trouble?: string;
  /** Whether the administrator's policy lets the provider run. */
  allowed: boolean;
  openSettings?: () => void;
  pickAgent: () => void;
}) {
  const accounts = useProjectAccounts();
  const account = allowed ? findAccount(accounts, thread) : undefined;
  const failed = failedAt(thread.messages);
  const info = useCliInfo(account, failed);
  const [fixing, fix] = useState(false);
  const [, hide] = useState(0);
  const need = account && cliNeed(account, info, failed);
  // One program serves all accounts of a provider, and a sign-in decides the models.
  function ended() {
    for (const { id, provider } of accounts)
      if (provider === thread.provider) {
        forgetModels(id);
        void readCli(id);
      }
    void checkAccounts().catch(() => {});
  }
  const dialog = fixing && account && info && (
    <CliDialog account={account} info={info} ended={ended} close={() => fix(false)} />
  );
  if (!need)
    return (
      <>
        {trouble && (
          <Banner tone="error" icon={<CircleAlert />} title={trouble}>
            {allowed &&
              (!account ? (
                <button onClick={pickAgent}>Select agent</button>
              ) : (
                openSettings && <button onClick={openSettings}>Open settings</button>
              ))}
          </Banner>
        )}
        {dialog}
      </>
    );
  const { key, title, detail, button, blocks } = need;
  if (!blocks && dismissed.has(key)) return dialog || null;
  return (
    <>
      <Banner
        tone={blocks ? "error" : "warning"}
        className="chat-provider"
        icon={<CircleAlert />}
        title={title}
        detail={detail}
        dismiss={
          blocks
            ? undefined
            : () => {
                dismissed.add(key);
                hide((count) => count + 1);
              }
        }
      >
        {info?.actions.length ? (
          <button onClick={() => fix(true)}>{button}</button>
        ) : (
          openSettings && <button onClick={openSettings}>Open settings</button>
        )}
      </Banner>
      {dialog}
    </>
  );
}
