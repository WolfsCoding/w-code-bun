import type { ComponentProps } from "react";
import "./controls.css";

type Props = ComponentProps<"button"> & {
  variant?: "primary" | "outline" | "ghost" | "muted" | "danger";
  size?: "sm" | "xs" | "compact" | "micro" | "dialog" | "icon-sm" | "icon-xs" | "icon-micro";
};
/** T3 Code's Button, in the colors of the theme. */
export const Button = ({ variant = "primary", size = "sm", className = "", ...props }: Props) => (
  <button
    type="button"
    {...props}
    className={"wc-button " + className}
    data-variant={variant}
    data-size={size}
  />
);
