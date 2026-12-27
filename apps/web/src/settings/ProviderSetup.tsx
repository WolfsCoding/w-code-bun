import { ChevronDown } from "@w-code/icons";
import { providerInfo } from "@w-code/agents/providers";
import type { CliAction, CliInfo, CliRun } from "@w-code/agents/clis";
import type { ShownAccount } from "../agents/accounts";
import { CliOutput } from "../agents/CliOutput";
import { rich, t } from "../i18n";
import { CommandLine } from "../ui/CommandLine";
import { Button } from "../ui/Button";
import { MenuButton } from "../ui/MenuButton";
import type { MenuItem } from "../ui/popover";
import { Redacted } from "../ui/Redacted";
import { Row } from "./Controls";

export type SetupProps = {
  account: ShownAccount;
  project?: {
    enabled: boolean;
    mixed: boolean;
    overridden: boolean;
    set: (value?: boolean) => void;
  };
  info?: CliInfo;
  /** The last command for this account. */
  run?: CliRun;
  /** Whether a command runs for any account. Only one can. */
  busy: boolean;
  /** Why a command for this account did not start. */
  failure?: string;
  start: (command: string) => void;
  reply: (line: string) => void;
  stop: () => void;
};
const actionsOf = (info: CliInfo | undefined, kind: CliAction["kind"]) =>
  info?.actions.filter((action) => action.kind === kind) ?? [];
export const actionOf = (info: CliInfo | undefined, kind: CliAction["kind"]) => actionsOf(info, kind)[0];
/** Its only installer, while the program is missing. A program that is there is installed again from the menu. */
const missing = ({ account, info }: SetupProps) =>
  account.installed ? undefined : actionOf(info, "install");
export const hasSetup = (props: SetupProps) =>
  props.account.enabled &&
  !!(props.run || props.failure || missing(props) || actionOf(props.info, "signIn"));

/** Installs the CLI of an account and signs it in, after T3 Code's ProviderSetupSection. */
export function ProviderSetup(props: SetupProps & { usingKey?: boolean }) {
  const { account, info, run, busy, failure, start, reply, stop } = props;
  const { name } = providerInfo[account.provider];
  const install = missing(props);
  const signIns = actionsOf(info, "signIn");
  const signOut = actionOf(info, "signOut");
  const methods = signIns.map(({ label, command }) => ({
    label: t(label),
    action: () => start(command),
  }));
  const button = (
    { command }: CliAction,
    label: string,
    variant: "primary" | "outline" | "ghost" = "outline",
  ) => (
    <Button variant={variant} disabled={busy} onClick={() => start(command)}>
      {label}
    </Button>
  );
  function control() {
    if (info?.signedIn) {
      if (!signOut && signIns.length === 1) return button(signIns[0], t("Switch account"));
      const several = methods.length > 1;
      const leave: MenuItem[] = signOut
        ? [
            {
              label: t("Sign out"),
              action: () => start(signOut.command),
              destructive: true,
              separatorBefore: true,
            },
          ]
        : [];
      return (
        <MenuButton
          variant="outline"
          disabled={busy}
          label={t("Manage account")}
          header={several && <h4>{t("Switch account")}</h4>}
          items={[...(several ? methods : [{ ...methods[0], label: t("Switch account") }]), ...leave]}
        >
          {t("Manage")}
          <ChevronDown />
        </MenuButton>
      );
    }
    const variant = info?.signedIn === false ? "primary" : "outline";
    return (
      <>
        {/* The CLI may be signed in without saying so. */}
        {signOut && info?.signedIn === undefined && button(signOut, t("Sign out"), "ghost")}
        {methods.length > 1 ? (
          <MenuButton variant={variant} disabled={busy} label={t("Sign-in method")} items={methods}>
            {t("Sign in")}
            <ChevronDown />
          </MenuButton>
        ) : (
          button(signIns[0], t("Sign in"), variant)
        )}
      </>
    );
  }
  return (
    <>
      {install && (
        <Row
          id="provider-install"
          title={t("Installation")}
          description={
            <>
              {t("Not installed. Installing runs this command from {source}:", {
                source: install.source,
              })}{" "}
              <CommandLine command={install.command} />
            </>
          }
        >
          {button(install, t("Install {name}", { name }), "primary")}
        </Row>
      )}
      {!props.usingKey && signIns.length > 0 && (
        <Row
          id="provider-account"
          title={account.managedCodex ? t("ChatGPT account") : t("Account")}
          description={
            info?.signedIn
              ? info.user
                ? rich("Signed in as {user}", {
                    user: <Redacted label={t("Toggle account email visibility")} text={info.user} />,
                  })
                : t("Signed in.")
              : info?.signedIn === false
                ? t("Sign in to use it here.")
                : t("{name} doesn't say whether you're signed in.", { name })
          }
        >
          {control()}
        </Row>
      )}
      {(run || failure) && (
        <div className="provider-run">
          {failure && <p role="alert">{failure}</p>}
          {run && <CliOutput run={run} reply={reply} />}
          {run?.status === "running" && (
            <Button variant="outline" onClick={stop}>
              {t("Cancel")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
