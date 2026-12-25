import type { ReactNode } from "react";
import { ChevronRight } from "@w-code/icons";
import { Button } from "./Button";

type Props = { label: string; open: boolean; toggle: (open: boolean) => void; children: ReactNode };
/** A button that shows what is below it, after T3 Code's Collapsible. What is closed keeps its state. */
export const Fold = ({ label, open, toggle, children }: Props) => (
  <div className="wc-fold">
    <Button variant="ghost" aria-expanded={open} onClick={() => toggle(!open)}>
      <ChevronRight />
      {label}
    </Button>
    <div hidden={!open}>{children}</div>
  </div>
);
