import { useEffect, useState } from "react";
import { Globe, HatGlasses, X } from "lucide-react";
import type { LocalServer, RecentPage } from "../../../packages/browser/types";
import { browser } from "./client";

export const siteName = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** What a tab without a page shows: the dev servers of this computer and the last pages. */
export function StartPage({
  ready,
  secret,
  open,
  signIn,
}: {
  ready: boolean;
  /** A private tab. */
  secret: boolean;
  open: (url: string) => void;
  signIn: () => void;
}) {
  const [servers, found] = useState<LocalServer[]>([]);
  const [recent, setRecent] = useState<RecentPage[]>([]);
  useEffect(() => {
    if (!ready) return;
    const look = () => browser.send({ type: "servers" });
    const stop = browser.listen((event) => {
      if (event.type === "servers") found(event.servers);
      if (event.type === "recent") setRecent(event.pages);
    });
    browser.send({ type: "recent" });
    look();
    // A dev server that starts now should show up without a click.
    const timer = setInterval(look, 5000);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [ready]);
  return (
    <div className="welcome fill wb-start">
      {secret ? <HatGlasses /> : <Globe />}
      {secret && (
        <>
          <strong>Private tab</strong>
          <p>
            Pages you open here are not remembered. Their cookies are gone when you close the last
            private tab.
          </p>
        </>
      )}
      {servers.length > 0 && (
        <>
          <strong>Local servers</strong>
          <div className="wb-servers">
            {servers.map(({ port, url, title }) => (
              <button key={port} onClick={() => open(url)}>
                <span className="clip">{title}</span>
                <kbd>localhost:{port}</kbd>
              </button>
            ))}
          </div>
        </>
      )}
      {!secret && recent.length > 0 && (
        <>
          <strong>Recent pages</strong>
          <div className="wb-servers">
            {recent.map(({ url, title }) => (
              <div className="row" key={url}>
                <button data-tip={url} onClick={() => open(url)}>
                  <span className="clip">{title}</span>
                  <kbd className="clip">{siteName(url)}</kbd>
                </button>
                <button
                  data-tip
                  aria-label={`Forget ${title}`}
                  onClick={() => browser.send({ type: "forgetRecent", url })}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {!secret && !servers.length && !recent.length && (
        <>
          <strong>No page open</strong>
          <p>Enter an address above, or run a dev script. Local servers show up here.</p>
        </>
      )}
      {!secret && !browser.read().device && (
        <button className="wb-import" disabled={!ready} onClick={signIn}>
          Import sign-ins…
        </button>
      )}
    </div>
  );
}
