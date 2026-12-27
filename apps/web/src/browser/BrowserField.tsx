import { useEffect, useState } from "react";
import { EllipsisVertical, Plus } from "@w-code/icons";
import type { Info } from "@w-code/contracts";
import {
  defaultProfile,
  maxProfiles,
  profileName,
  type BrowserProfile,
  type SignInProfile,
} from "@w-code/browser/types";
import { resolvePreferences } from "@w-code/preferences";
import { isDecided } from "@w-code/policy";
import { FieldControl, Row, type ControlProps } from "../settings/Controls";
import type { Field } from "../settings/catalog";
import { ActionMenu, ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { browser, changeProfile, newProfileName, useBrowserState } from "./client";
import { SignIns } from "./SignIns";
import "./settings.css";

type Props = ControlProps & { field: Field; info: Info };

export function BrowserField(props: Props) {
  const { field, controller, scope, info } = props;
  if (field.id === "agentBrowser") return <FieldControl {...{ field, controller, scope }} />;
  if (field.kind === "browserProfiles") return <ProfileSettings {...props} />;
  const search = field.id === "browserSearch" || field.id === "browserSearchUrl";
  const unavailable =
    !search && !info.desktop
      ? "Only available in the desktop app."
      : scope === "project"
        ? "Saved on this device. Select All projects to change it."
        : undefined;
  return <FieldControl {...{ field, controller, unavailable }} scope="device" />;
}

function ProfileSettings({ field, controller, scope, info }: Props) {
  const { profiles, ready, device } = useBrowserState(!!info.browser);
  const { browserDefaultProfile } = resolvePreferences(controller.stored, "device");
  const current = profiles.some((p) => p.id === browserDefaultProfile) ? browserDefaultProfile : "";
  const disabled = !info.desktop || device || !ready;
  const readOnly = scope === "project" || isDecided(controller.stored.policy, "browserDefaultProfile");
  const [menu, open] = useState<{ anchor: HTMLElement; profile?: BrowserProfile }>();
  const [confirmation, confirm] = useState<Confirmation>();
  const [sources, setSources] = useState<SignInProfile[]>();
  const [source, importing] = useState<string>();
  const [status, report] = useState("");
  useEffect(
    () =>
      browser.listen((event) => {
        if (event.type === "signIns" && event.profiles) setSources(event.profiles);
        if (event.type === "signIns" && event.status) setSources((previous) => previous ?? []);
        if (event.type === "error") report(event.message);
      }),
    [],
  );
  const browsers = [...new Set(sources?.map((p) => p.name.split(" · ")[0]))];
  const limit = profiles.length >= maxProfiles;
  function options({ id, name }: BrowserProfile) {
    return [
      {
        label: "Set as default",
        disabled: current === id || readOnly,
        action: () => controller.write("device", { browserDefaultProfile: id }),
      },
      {
        label: "Clear cookies and cache",
        action: () =>
          confirm({
            title: `Clear “${name}”’s cookies and cache?`,
            description:
              "You are signed out of its sites. Server browser tabs open in this profile close now.",
            destructive: true,
            initialFocus: "cancel",
            confirmLabel: "Clear data",
            onConfirm: async () => {
              await changeProfile({ type: "clearProfile", profile: id });
              report(`Cleared ${name}'s cookies and cache`);
            },
          }),
      },
      ...(id
        ? [
            {
              label: "Remove profile and data",
              destructive: true,
              action: () =>
                confirm({
                  title: `Remove “${name}”?`,
                  description:
                    "Its cookies and logins are deleted. Browser tabs open in this profile close now.",
                  destructive: true,
                  initialFocus: "cancel",
                  confirmLabel: "Remove profile",
                  onConfirm: async () => {
                    await changeProfile({ type: "removeProfile", profile: id });
                    report("");
                  },
                }),
            },
          ]
        : []),
    ];
  }
  return (
    <Row
      id={field.id}
      title={field.title}
      unavailable={!info.desktop ? "Only available in the desktop app." : undefined}
      description={field.description}
      below={
        <div className="pref-browser-profiles">
          {[defaultProfile, ...profiles].map((profile) => {
            const { id, name } = profile;
            return (
              <div key={id} className="row">
                {id ? (
                  <TextField
                    key={name}
                    size="sm"
                    disabled={disabled}
                    aria-label={`Rename ${name}`}
                    defaultValue={name}
                    maxLength={48}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.value = name;
                      }
                      if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
                    }}
                    onBlur={({ currentTarget }) => {
                      const next = profileName(currentTarget.value);
                      currentTarget.value = next || name;
                      if (next && name !== next)
                        browser.send({ type: "renameProfile", profile: id, name: next });
                    }}
                  />
                ) : (
                  <span>{name}</span>
                )}
                {current === id && <small>Default</small>}
                <button
                  aria-haspopup="menu"
                  disabled={disabled}
                  aria-label={`${name} options`}
                  onClick={(e) => open({ anchor: e.currentTarget, profile })}
                >
                  <EllipsisVertical />
                </button>
              </div>
            );
          })}
          {status && <p role="status">{status}</p>}
          {confirmation && <ConfirmDialog dialog={confirmation} close={() => confirm(undefined)} />}
          {source && <SignIns source={source} close={() => importing(undefined)} />}
        </div>
      }
    >
      <button
        className="pref-action"
        disabled={disabled}
        aria-haspopup="menu"
        onClick={(e) => {
          open({ anchor: e.currentTarget });
          report("");
          setSources(undefined);
          browser.send({ type: "signIns" });
        }}
      >
        <Plus /> Add profile
      </button>
      {menu && (
        <ActionMenu
          anchor={menu.anchor}
          label={menu.profile?.name ?? "Add profile"}
          onClose={() => open(undefined)}
          items={
            menu.profile
              ? options(menu.profile)
              : [
                  {
                    label: "Blank profile",
                    disabled: limit,
                    action: () =>
                      void changeProfile({
                        type: "addProfile",
                        name: newProfileName("New profile"),
                      }).catch((error) => report(error.message)),
                  },
                  ...(limit ? [{ label: "You’ve reached the profile limit", disabled: true }] : []),
                  { label: "Import from", disabled: true, separatorBefore: true },
                  ...browsers.map((name) => ({ label: name, action: () => importing(name) })),
                  ...(!browsers.length
                    ? [
                        {
                          label: sources ? "No supported browsers found" : "Looking for browsers…",
                          disabled: true,
                        },
                      ]
                    : []),
                ]
          }
        />
      )}
    </Row>
  );
}
