import { Copy as CopyIcon } from "@w-code/icons";
import { useCopy } from "../chat/reply/Copy";
import { t } from "../i18n";
import { Button } from "./Button";
import "./controls.css";

/** A command to run by hand, with a button that copies it. After T3 Code's ManualCommand. */
export function CommandLine({ command }: { command: string }) {
  const { state, copy, icon } = useCopy(<CopyIcon />);
  return (
    <span className="wc-command">
      <code className="clip">{command}</code>
      <Button
        size="icon-xs"
        variant="muted"
        data-tip
        aria-label={state ? t(state) : t("Copy command")}
        onClick={() => void copy(() => navigator.clipboard.writeText(command))}
      >
        {icon}
      </Button>
    </span>
  );
}
