import { ArrowRight, ArrowRightLeft } from "@w-code/icons";
import { accountLabel, useAccounts } from "../agents/accounts";
import { Logo } from "./Controls";
import { modelName } from "./models";
import type { Ran } from "./switches";
import { useLiveModels } from "./useModels";

/** T3 Code's HandoffRow: the line where another agent took the conversation over. */
export function Handoff({ from, to, pending }: { from: Ran; to: Ran; pending?: boolean }) {
  const live = useLiveModels();
  const accounts = useAccounts();
  const end = (ran: Ran) => (
    <span className="chat-handoff-end">
      <Logo id={ran.provider} />
      {from.provider === to.provider ? accountLabel(accounts, ran) : modelName(ran, live)}
    </span>
  );
  return (
    <div className="chat-status chat-divider" role="separator">
      <ArrowRightLeft />
      <span className="chat-handoff">
        {pending ? "Context handoff pending" : "Context handoff"}
        {end(from)}
        <ArrowRight />
        {end(to)}
      </span>
    </div>
  );
}
