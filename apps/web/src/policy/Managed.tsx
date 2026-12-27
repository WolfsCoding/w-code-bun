import { createContext, use, type ReactNode } from "react";
import { Lock } from "@w-code/icons";
import type { Policy } from "@w-code/policy";
import "./policy.css";

/** What the administrator of this computer decided. It is read once, when the app starts. */
export const PolicyContext = createContext<Policy | undefined>(undefined);
export const usePolicy = () => use(PolicyContext);
export const notAllowed = ({ organization }: Policy) => `${organization} does not allow this.`;

/** Controls the policy decides. They stay visible with their value. */
export function Held({ when, children }: { when: boolean; children: ReactNode }) {
  return when ? (
    <div className="policy-held" inert>
      {children}
    </div>
  ) : (
    children
  );
}

/** Who decides a setting, under its description. */
export function ManagedBy({ policy }: { policy: Policy }) {
  return (
    <span className="policy-note">
      <Lock aria-hidden="true" />
      {`Managed by ${policy.organization}`}
    </span>
  );
}

export function PolicyBanner() {
  const policy = usePolicy();
  if (!policy) return null;
  const { organization, supportUrl } = policy;
  return (
    <p className="policy-note policy-banner" role="note">
      <Lock aria-hidden="true" />
      {`This computer is managed by ${organization}.`}
      {supportUrl && (
        <a href={supportUrl} target="_blank" rel="noopener noreferrer">
          Get help
        </a>
      )}
    </p>
  );
}
