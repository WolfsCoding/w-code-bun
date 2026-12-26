import type { ComponentProps } from "react";
import "./ui.css";

type Native = Omit<ComponentProps<"input">, "type" | "size" | "ref">;

/** The app's checkbox. The small one fits a line of code or text. */
export const Checkbox = ({
  checked,
  size,
  className = "",
  ...props
}: Omit<Native, "checked"> & { checked: boolean | "mixed"; size?: "sm" }) => (
  <input
    {...props}
    type="checkbox"
    className={"wc-check " + className}
    data-size={size}
    checked={checked === true}
    ref={(node) => {
      if (node) node.indeterminate = checked === "mixed";
    }}
  />
);

/** The app's radio button. */
export const Radio = ({ className = "", ...props }: Native) => (
  <input {...props} type="radio" className={"wc-check " + className} />
);

/** Looks like a checkbox or radio button, for a row that is the control itself. */
export const CheckMark = ({ checked, round }: { checked: boolean; round?: boolean }) => (
  <span className="wc-check" aria-hidden="true" data-checked={checked} data-round={round} />
);
