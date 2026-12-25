import type { ComponentProps } from "react";
import { Search } from "@w-code/icons";
import "./ui.css";

type FieldProps = Omit<ComponentProps<"input">, "size"> & {
  size?: "sm";
  /** For commands, paths and IDs. */
  code?: boolean;
};
/** The app's text box. The small one fits a row of settings or a toolbar. */
export const TextField = ({ type = "text", size, code, className = "", ...props }: FieldProps) => (
  <input {...props} type={type} className={"wc-field " + className} data-size={size} data-code={code} />
);

/** The app's box for longer text. */
export const TextArea = ({
  code,
  className = "",
  ...props
}: ComponentProps<"textarea"> & { code?: boolean }) => (
  <textarea {...props} className={"wc-field " + className} data-code={code} />
);

/** A text box that starts with a magnifier. What it is given shows after the text. */
export const SearchField = ({ size, className = "", children, ...props }: FieldProps) => (
  <label className={"wc-field wc-search-field " + className} data-size={size}>
    <Search />
    <input type="text" autoComplete="off" spellCheck={false} {...props} />
    {children}
  </label>
);
