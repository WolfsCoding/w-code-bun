import { useEffect, useState, type ReactNode } from "react";
import { Check, Clipboard, X } from "@w-code/icons";

/** The label of a copy button, which says for a moment how the last copy went. */
export function useCopy(idle: ReactNode = <Clipboard />) {
  const [state, set] = useState("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => set(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy(write: () => Promise<void>) {
    try {
      await write();
      set("Copied");
    } catch {
      set("Unable to copy");
    }
  }
  const icon = state === "Copied" ? <Check /> : state ? <X /> : idle;
  return { state, copy, icon };
}

export function Copy({
  text,
  title = "Copy message",
  icon: idle,
}: {
  text: string;
  title?: string;
  icon?: ReactNode;
}) {
  const { state, copy, icon } = useCopy(idle);
  return (
    <button
      data-tip
      aria-label={state || title}
      onClick={() => void copy(() => navigator.clipboard.writeText(text))}
    >
      {icon}
    </button>
  );
}
