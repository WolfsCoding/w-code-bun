import { useEffect, useState } from "react";
import { Check, Clipboard, X } from "lucide-react";

/** The label of a copy button, which says for a moment how the last copy went. */
export function useCopy() {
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
  const icon = state === "Copied" ? <Check /> : state ? <X /> : <Clipboard />;
  return { state, copy, icon };
}

export function Copy({ text, title = "Copy message" }: { text: string; title?: string }) {
  const { state, copy, icon } = useCopy();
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
