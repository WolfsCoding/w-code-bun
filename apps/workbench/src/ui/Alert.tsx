import type { ReactNode } from "react";
import { Info, TriangleAlert } from "@w-code/icons";
import "./controls.css";

type Props = {
  tone?: "info" | "warning" | "error";
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  /** The button that deals with it. */
  action?: ReactNode;
};
/** A notice in a frame, after T3 Code's Alert. */
export const Alert = ({ tone = "info", icon, title, children, action }: Props) => (
  <div className="wc-alert" data-tone={tone} role={tone === "error" ? "alert" : "status"}>
    {icon ?? (tone === "info" ? <Info /> : <TriangleAlert />)}
    <div>
      {title && <strong>{title}</strong>}
      {children}
    </div>
    {action}
  </div>
);
