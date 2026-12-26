import { accountName } from "@w-code/agents/accounts";
import { parseColor, textOn, toHex } from "@w-code/themes/color";
import type { ShownAccount } from "./accounts";

/** The first letter of an account on its provider's logo, which alone can't tell it from others. */
export function AccountInitial({ account }: { account: ShownAccount }) {
  const { id, provider, color } = account;
  if (id === provider && !color) return null;
  return (
    <i
      className="account-initial"
      aria-hidden="true"
      style={color ? { background: color, color: toHex(textOn(parseColor(color)!)) } : undefined}
    >
      {[...accountName(account)][0].toUpperCase()}
    </i>
  );
}
