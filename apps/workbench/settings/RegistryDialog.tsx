import { useEffect, useRef, useState } from "react";
import { Blocks, ExternalLink, Search } from "lucide-react";
import { searchRegistry, type RegistryAgent } from "../../../packages/agents/registry";
import { call } from "../app/api";
import { t } from "../i18n";
import { Modal } from "../ui/dialogs";
import "./registry.css";

type Props = {
  /** Called when an agent was added. */
  added: () => void;
  close: () => void;
};
/** Finds agents in the ACP Registry and adds them, after T3 Code's AcpRegistrySearchStep. */
export function RegistryDialog({ added, close }: Props) {
  const [agents, setAgents] = useState<RegistryAgent[]>();
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState("");
  const live = useRef(true);
  const change = (id: string, patch: Partial<RegistryAgent>) =>
    setAgents((all) => all?.map((agent) => (agent.id === id ? { ...agent, ...patch } : agent)));
  // The host goes on when the dialog closes, and a second call waits for the first one.
  async function add({ id }: RegistryAgent) {
    setFailure("");
    change(id, { adding: true });
    try {
      await call("addRegistryAgent", id);
      added();
      if (live.current) change(id, { added: true });
    } catch (error) {
      if (live.current) setFailure((error as Error).message);
    }
    if (live.current) change(id, { adding: false });
  }
  useEffect(() => {
    live.current = true;
    call("registryAgents").then(
      (found) => {
        if (!live.current) return;
        setAgents(found);
        for (const agent of found) if (agent.adding) void add(agent);
      },
      (error: Error) => live.current && setFailure(error.message),
    );
    return () => {
      live.current = false;
    };
  }, []);
  const shown = agents && searchRegistry(agents, query);
  return (
    <Modal label={t("Find agents")} className="wc-confirm registry-dialog" close={close}>
      <div className="wc-confirm-copy">
        <h2>{t("Find agents")}</h2>
        <p>
          {t(
            "Agents from the ACP Registry, made by others. Add downloads one and runs it with your permissions. It decides itself what it asks you about, in Supervised too.",
          )}
        </p>
        {failure && <p role="alert">{t(failure)}</p>}
      </div>
      <div className="wc-command-input">
        <Search />
        <input
          data-initial-focus
          type="search"
          aria-label={t("Search the ACP Registry")}
          placeholder={t("Search agents…")}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <ul className="registry-list" aria-label={t("Agents")} aria-busy={!agents && !failure}>
        {shown?.map((agent) => (
          <li key={agent.id}>
            {agent.icon ? <img alt="" src={agent.icon} /> : <Blocks />}
            <div>
              <span className="clip">
                {agent.name} <small>{agent.version}</small>
              </span>
              <small className="clip" data-tip={agent.description}>
                {agent.description}
              </small>
            </div>
            {agent.about && (
              <a
                data-tip
                aria-label={t("About {name}", { name: agent.name })}
                href={agent.about}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink />
              </a>
            )}
            <button
              className="pref-action"
              aria-label={`${agent.added ? t("Added") : agent.adding ? t("Downloading…") : t("Add")} ${agent.name}`}
              disabled={agent.added || agent.adding}
              onClick={() => void add(agent)}
            >
              {agent.added ? t("Added") : agent.adding ? t("Downloading…") : t("Add")}
            </button>
          </li>
        ))}
        {!shown?.length && !failure && (
          <li role="status">{shown ? t("No compatible agents found") : t("Searching the registry…")}</li>
        )}
      </ul>
      <div className="wc-confirm-actions">
        <button onClick={close}>{t("Close")}</button>
      </div>
    </Modal>
  );
}
