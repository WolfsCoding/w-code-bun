import type { ReactNode } from "react";
import { X } from "@w-code/icons";

/** A notice on top of the message box, joined to it and to the notices around it. */
export function Banner({
  tone,
  className = "",
  icon,
  title,
  detail,
  dismiss,
  dismissLabel = "Dismiss",
  children,
}: {
  tone?: "warning" | "error";
  className?: string;
  icon: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  dismiss?: () => void;
  dismissLabel?: string;
  /** The buttons at the end. */
  children?: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      data-tone={tone}
      className={"chat-banner chat-notice row " + className}
    >
      {icon}
      <span className="chat-notice-text">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {(children || dismiss) && (
        <span className="chat-notice-actions row">
          {children}
          {dismiss && (
            <button data-tip aria-label={dismissLabel} onClick={dismiss}>
              <X />
            </button>
          )}
        </span>
      )}
    </div>
  );
}
