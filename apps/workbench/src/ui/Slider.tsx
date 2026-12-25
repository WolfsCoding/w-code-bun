import type { ComponentProps } from "react";
import "./ui.css";

/** The app's slider. */
export const Slider = ({ className = "", ...props }: Omit<ComponentProps<"input">, "type">) => (
  <input {...props} type="range" className={"wc-slider " + className} />
);
