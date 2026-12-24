import { useState, type ReactNode } from "react";
import { FindBar } from "./FindBar";
import type { Tab } from "./layout";
import "./tools.css";

/** The screen of a terminal, with what helps to read its output. */
export function SessionTools({ tab, children }: { tab: Tab; children: ReactNode }) {
  const [opened, open] = useState(0);
  tab.find.current = () => open((times) => times + 1);
  return (
    <>
      {children}
      {opened > 0 && <FindBar terminal={tab.terminal} opened={opened} close={() => open(0)} />}
    </>
  );
}
