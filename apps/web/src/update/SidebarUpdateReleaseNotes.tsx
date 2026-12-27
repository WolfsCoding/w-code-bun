// Adapted from T3 Code's SidebarUpdateReleaseNotes. See licenses/t3code.txt.
import { ExternalLinkIcon } from "lucide-react";
import type { UpdateState } from "@w-code/contracts/update";
import { call } from "../app/api";

function formatReleaseAge(releasedAt?: string) {
  if (!releasedAt) return "";
  const time = Date.parse(releasedAt);
  if (!Number.isFinite(time)) return "";
  const days = Math.max(0, Math.floor((Date.now() - time) / 86400000));
  if (days) return days + "d ago";
  const hours = Math.floor((Date.now() - time) / 3600000);
  return hours > 0 ? hours + "h ago" : "today";
}

export function SidebarUpdateReleaseNotes({ state, title }: { state: UpdateState; title: string }) {
  const age = formatReleaseAge(state.changes?.find((note) => note.version === state.next)?.releasedAt);
  return (
    <div className="update-notes">
      <div className="update-title">{title}</div>
      <div className="update-version">
        {state.next}
        {age && " · " + age}
      </div>
      <div className="update-history scroll">
        {state.changes?.map(({ version, commits }, index) => {
          const releaseUrl =
            "https://github.com/WolfsCoding/w-code-bun/releases/tag/v" + encodeURIComponent(version);
          return (
            <section key={version}>
              <h3>{index === 0 ? "What's changed" : "Changes in " + version}</h3>
              {commits.length ? (
                <ul>
                  {commits.map(({ hash, subject }) => {
                    const highlight = /^\*\*([^*]+)\*\* (.+)$/.exec(subject);
                    return (
                      <li key={hash} title={hash}>
                        {highlight ? (
                          <>
                            <strong>{highlight[1]}</strong> {highlight[2]}
                          </>
                        ) : (
                          subject
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p>No new commits in this build.</p>
              )}
              <a
                href={releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void call("openLink", releaseUrl);
                }}
              >
                View release on GitHub <ExternalLinkIcon size={12} />
              </a>
            </section>
          );
        })}
      </div>
    </div>
  );
}
