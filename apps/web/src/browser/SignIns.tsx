import { useEffect, useState } from "react";
import { defaultProfile, maxProfiles, type SignInProfile, type SignInSite } from "@w-code/browser/types";
import { Select } from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { SearchField } from "../ui/TextField";
import { browser, changeProfile, newProfileName, useBrowserState } from "./client";

/** Copies the sign-ins of chosen sites from another browser into a profile of this one. */
export function SignIns({ into, source, close }: { into?: string; source?: string; close: () => void }) {
  const { profiles: targets, ready } = useBrowserState(true);
  const canCreate = targets.length < maxProfiles;
  const [target, setTarget] = useState(source && canCreate ? "new" : (into ?? ""));
  const [busy, setBusy] = useState(false);
  const [profiles, setProfiles] = useState<SignInProfile[]>();
  const [profile, setProfile] = useState("");
  const [sites, setSites] = useState<SignInSite[]>();
  const [chosen, choose] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    const stop = browser.listen((event) => {
      if (event.type !== "signIns") return;
      if (event.profiles)
        setProfiles(event.profiles.filter((p) => !source || p.name.startsWith(source + " · ")));
      if (event.sites) setSites(event.sites);
      if (event.status) setBusy(false);
      setStatus(event.status ?? "");
    });
    browser.send({ type: "signIns" });
    return stop;
  }, [source]);
  async function importSites() {
    setBusy(true);
    setStatus("Importing…");
    try {
      let destination = target;
      if (target === "new") {
        const id = await changeProfile({ type: "addProfile", name: newProfileName(source!) });
        if (!id) throw Error("Could not create the profile.");
        destination = id;
        setTarget(id);
      }
      browser.send({ type: "importSignIns", profile, sites: chosen, into: destination });
    } catch (error) {
      setBusy(false);
      setStatus(String(error));
    }
  }
  const found = sites?.filter(({ site }) => site.includes(filter.trim().toLowerCase()));
  return (
    <Modal label="Import sign-ins" className="wc-confirm wb-signins" close={close}>
      <div className="wc-confirm-copy">
        <h2>{source ? "Import from " + source : "Import sign-ins"}</h2>
        <p>
          Stay signed in to sites you use in Firefox or Zen. Only the sites you choose are copied, and
          your other browser is not changed. Chrome, Edge and similar browsers do not let other apps read
          their sign-ins.
        </p>
        <p>
          Agents can use a site you import, as you, under the permission mode of their thread. Leave out
          anything they should not touch.
        </p>
        {source && (
          <Select<string>
            label="Destination profile"
            disabled={busy}
            value={target}
            options={[
              ...(canCreate ? [["new", "New profile"] as const] : []),
              ...[defaultProfile, ...targets].map(({ id, name }) => [id, name] as const),
            ]}
            onChange={setTarget}
          />
        )}
        {!sites ? (
          <div className="wb-choices">
            {profiles?.map(({ id, name }) => (
              <button
                key={id}
                onClick={() => {
                  setProfile(id);
                  browser.send({ type: "signInSites", profile: id });
                }}
              >
                {name}
              </button>
            ))}
            {profiles?.length === 0 && <p>No Firefox or Zen profile found on this computer.</p>}
          </div>
        ) : (
          <>
            <SearchField
              autoFocus
              aria-label="Find a site"
              placeholder="Find a site"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="wb-choices" role="group" aria-label="Sites">
              {found!.map(({ site, cookies }) => (
                <label key={site}>
                  <Checkbox
                    checked={chosen.includes(site)}
                    onChange={(e) =>
                      choose(
                        e.target.checked ? [...chosen, site] : chosen.filter((name) => name !== site),
                      )
                    }
                  />
                  <span className="fill clip">{site}</span>
                  <small>{cookies === 1 ? "1 cookie" : cookies + " cookies"}</small>
                </label>
              ))}
              {!found!.length && <p>No site found.</p>}
            </div>
          </>
        )}
        <p role="status">{status}</p>
      </div>
      <DialogActions>
        {!source && (
          <DialogButton onClick={() => browser.send({ type: "clearSignIns", into })}>
            Remove all cookies
          </DialogButton>
        )}
        <DialogButton onClick={close}>Close</DialogButton>
        {sites && (
          <DialogButton
            variant="primary"
            disabled={!chosen.length || busy || !ready || (target === "new" && !canCreate)}
            onClick={importSites}
          >
            {chosen.length === 1 ? "Import 1 site" : `Import ${chosen.length} sites`}
          </DialogButton>
        )}
      </DialogActions>
    </Modal>
  );
}
