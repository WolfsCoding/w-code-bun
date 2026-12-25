import type { ReactNode } from "react";
import { Check, X } from "@w-code/icons";
import { t } from "../i18n";
import { Button } from "./Button";
import { Modal } from "./dialogs";
import "./controls.css";

type Props = { title: string; description: string; close: () => void; children: ReactNode };
/** A dialog that goes through steps, after T3 Code's WizardPopup. */
export const Wizard = ({ title, close, children }: Omit<Props, "description">) => (
  <Modal label={title} className="wc-wizard" close={close}>
    <Button
      size="icon-sm"
      variant="muted"
      className="wc-wizard-close"
      aria-label={t("Close")}
      onClick={close}
    >
      <X />
    </Button>
    {children}
  </Modal>
);
export const WizardHeader = ({ title, description, children }: Omit<Props, "close">) => (
  <header>
    <h2>{title}</h2>
    <p>{description}</p>
    {children}
  </header>
);
type StepsProps = {
  steps: readonly string[];
  /** What was chosen in each step, shown once it is done. */
  summaries: readonly string[];
  current: number;
  go: (step: number) => void;
  disabled?: boolean;
};
export const WizardSteps = ({ steps, summaries, current, go, disabled }: StepsProps) => (
  <ol aria-label={t("Setup progress")}>
    {steps.map((step, i) => (
      <li key={step}>
        <button
          type="button"
          aria-current={i === current ? "step" : undefined}
          aria-label={t("{step}, step {number}", { step, number: i + 1 })}
          disabled={disabled}
          onClick={() => go(i)}
        >
          <span aria-hidden="true" data-done={i < current}>
            {i < current ? <Check /> : i + 1}
          </span>
          <span className="clip">
            {i < current ? t("{step}: {summary}", { step, summary: summaries[i] }) : step}
          </span>
        </button>
      </li>
    ))}
  </ol>
);
export const WizardPanel = ({ children }: { children: ReactNode }) => (
  <div className="wc-wizard-panel">{children}</div>
);
export const WizardFooter = ({ children }: { children: ReactNode }) => <footer>{children}</footer>;
