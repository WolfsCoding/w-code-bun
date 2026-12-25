import type { ComponentProps } from "react";
import "./ui.css";

type FieldProps = ComponentProps<"input"> & {
  /** For commands, paths and IDs. */
  code?: boolean;
};
/** The app's text box. */
export const TextField = ({ type = "text", code, className = "", ...props }: FieldProps) => (
  <input {...props} type={type} className={"wc-field " + className} data-code={code} />
);
