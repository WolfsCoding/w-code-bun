import { accountName, type Account } from "@w-code/agents/accounts";
import { parseColor, textOn, toHex } from "@w-code/themes/color";

/** The first letters of the first two words, or the first two of the only one. */
function initials(name: string) {
  const split = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const found = split(name);
  const words = found.length === 1 ? split(name.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")) : found;
  const letters = words.length === 1 ? [...words[0]] : words.map((word) => [...word][0]);
  return letters.slice(0, 2).join("").toUpperCase();
}

type Props = { account: Pick<Account, "provider" | "name" | "color"> };
/** The logo with the initials of the account in its color, after T3 Code's ProviderInstanceIcon. */
export function ProviderLogo({ account }: Props) {
  const { provider, color } = account;
  return (
    <span className="provider-logo">
      <img className="provider" alt="" src={"/" + provider + ".svg"} />
      {color && (
        <i aria-hidden="true" style={{ background: color, color: toHex(textOn(parseColor(color)!)) }}>
          {initials(accountName(account))}
        </i>
      )}
    </span>
  );
}
