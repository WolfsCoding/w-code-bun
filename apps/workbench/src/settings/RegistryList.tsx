import { useEffect, useRef, useState } from "react";
import { Blocks, ChevronDown, ExternalLink, LoaderCircle, Search } from "@w-code/icons";
import { searchRegistry, type RegistryAgent } from "@w-code/agents/registry";
import { checkAccounts } from "../agents/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { MenuButton } from "../ui/MenuButton";
import "./registry.css";

type Props = {
  choose: (agent: RegistryAgent) => void;
  /** Opens the form for a program that is already installed, or for the ID of an agent. */
  manual: (kind: "command" | "agentId") => void;
};
/** Finds agents in the ACP Registry, after T3 Code's AcpRegistrySearchStep. */
export function RegistryList({ choose, manual }: Props) {
  const [agents, setAgents] = useState<RegistryAgent[]>();
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState("");
  const live = useRef(true);
  const change = (id: string, patch: Partial<RegistryAgent>) =>
    setAgents((all) => all?.map((agent) => (agent.id === id ? { ...agent, ...patch } : agent)));
  // A download goes on when the dialog closes, and a second call waits for the first one.
  async function follow({ id }: RegistryAgent) {
    const added = await call("addRegistryAgent", id)
      .then(checkAccounts)
      .then(
        () => true,
        (error: Error) => {
          if (live.current) setFailure(error.message);
          return false;
        },
      );
    if (live.current) change(id, { adding: false, added });
  }
  async function load() {
    setFailure("");
    try {
      const found = await call("registryAgents");
      if (!live.current) return;
      setAgents(found);
      for (const agent of found) if (agent.adding) void follow(agent);
    } catch (error) {
      if (live.current) setFailure((error as Error).message);
    }
  }
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, []);
  const shown = agents && searchRegistry(agents, query);
  return (
    <section className="registry" aria-label={t("ACP Registry")}>
      <div className="registry-heading">
        <div>
          <h3>{t("More agents")}</h3>
          <p>{t("Agents from the ACP Registry, an open list of coding agents.")}</p>
        </div>
        <MenuButton
          variant="outline"
          label={t("Set up manually")}
          items={[
            { label: t("Run a local command"), action: () => manual("command") },
            { label: t("Enter a registry ID"), action: () => manual("agentId") },
          ]}
        >
          {t("Set up manually")}
          <ChevronDown />
        </MenuButton>
      </div>
      <label className="registry-search">
        <Search />
        <input
          type="text"
          role="searchbox"
          aria-label={t("Search ACP Registry")}
          placeholder={t("Search agents…")}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") e.preventDefault();
            if (e.key !== "Escape" || !query) return;
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }}
        />
      </label>
      {failure && (
        <Alert
          tone="error"
          action={
            !agents && (
              <Button size="xs" variant="outline" onClick={() => void load()}>
                {t("Try again")}
              </Button>
            )
          }
        >
          {t(failure)}
        </Alert>
      )}
      {!shown && !failure && (
        <p className="registry-loading" role="status">
          <LoaderCircle className="spin" />
          {t("Loading agents…")}
        </p>
      )}
      {shown && !shown.length && (
        <div className="registry-empty" role="status">
          <strong>{t("No compatible agents found")}</strong>
          <span>{t("Try a broader search.")}</span>
        </div>
      )}
      {!!shown?.length && (
        <ul aria-label={t("Agents")}>
          {shown.map((agent) => (
            <li key={agent.id}>
              {agent.icon ? <img alt="" src={agent.icon} /> : <Blocks />}
              <div>
                <span className="clip">{agent.name}</span>
                <small className="clip" data-tip={agent.description}>
                  {agent.description}
                </small>
              </div>
              <span>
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
                {agent.added ? (
                  <small>{t("Added")}</small>
                ) : (
                  <Button
                    variant="outline"
                    aria-label={
                      agent.adding
                        ? t("Downloading {name}", { name: agent.name })
                        : t("Choose {name}", { name: agent.name })
                    }
                    disabled={agent.adding}
                    onClick={() => choose(agent)}
                  >
                    {agent.adding && <LoaderCircle className="spin" />}
                    {agent.adding ? t("Downloading…") : t("Choose")}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
