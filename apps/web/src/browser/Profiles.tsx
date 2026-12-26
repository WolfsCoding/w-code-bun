import { useEffect, useState } from "react";
import { Trash2 } from "@w-code/icons";
import { profileName } from "@w-code/browser/types";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { browser, useBrowserState } from "./client";

/** Adds, renames and removes the profiles that pages can open in. */
export function Profiles({ close }: { close: () => void }) {
  const { profiles } = useBrowserState(true);
  const [name, type] = useState("");
  const [removing, remove] = useState<string>();
  const [problem, setProblem] = useState("");
  useEffect(
    () =>
      browser.listen((event) => {
        if (event.type === "profiles") setProblem("");
        if (event.type === "error") setProblem(event.message);
      }),
    [],
  );
  return (
    <Modal label="Browser profiles" className="wc-confirm wb-profiles" close={close}>
      <div className="wc-confirm-copy">
        <h2>Browser profiles</h2>
        <p>
          Every profile has its own cookies and sign-ins, so you can be signed in to a site as different
          people. Choose one from the arrow beside New tab.
        </p>
        <div className="wb-choices">
          {profiles.map((profile) =>
            removing === profile.id ? (
              <div className="row" key={profile.id} role="group" aria-label={"Remove " + profile.name}>
                <span className="fill">
                  Remove <b>{profile.name}</b>? Its tabs close and its data is deleted.
                </span>
                <button autoFocus onClick={() => remove(undefined)}>
                  Keep
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    remove(undefined);
                    browser.send({ type: "removeProfile", profile: profile.id });
                  }}
                >
                  Remove
                </button>
              </div>
            ) : (
              <div className="row" key={profile.id}>
                <TextField
                  size="sm"
                  aria-label={"Name of " + profile.name}
                  key={profile.name}
                  defaultValue={profile.name}
                  maxLength={48}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => {
                    const next = profileName(e.target.value);
                    if (!next) e.target.value = profile.name;
                    else if (next !== profile.name)
                      browser.send({ type: "renameProfile", profile: profile.id, name: next });
                  }}
                />
                <button
                  data-tip
                  aria-label={"Remove " + profile.name}
                  onClick={() => remove(profile.id)}
                >
                  <Trash2 />
                </button>
              </div>
            ),
          )}
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!profileName(name)) return;
            browser.send({ type: "addProfile", name });
            type("");
          }}
        >
          <TextField
            size="sm"
            autoFocus
            aria-label="New profile"
            placeholder="New profile"
            maxLength={48}
            value={name}
            onChange={(e) => type(e.target.value)}
          />
          <button disabled={!profileName(name)}>Add</button>
        </form>
        <p role="status">{problem}</p>
      </div>
      <DialogActions>
        <DialogButton onClick={close}>Close</DialogButton>
      </DialogActions>
    </Modal>
  );
}
