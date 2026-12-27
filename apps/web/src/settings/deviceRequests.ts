import type { DevicePreferences, DeviceSettingMethod, Methods } from "@w-code/contracts";
import type { DeviceState, CloudSource, DeviceMachine } from "@w-code/devices";
import { call } from "../app/api";

export type Snapshot = ReturnType<Methods["deviceSettings"]>;
export type Environment = {
  id: string;
  label: string;
  readOnly: boolean;
  settings: DevicePreferences;
  state?: DeviceState;
  sources: CloudSource[];
  gatewayUrl?: string;
  locked: Snapshot["locked"];
  access: boolean;
  override: boolean;
  write: (patch: Partial<DevicePreferences>, reset?: boolean) => Promise<void>;
  update: (sources: CloudSource[]) => void;
};
export async function request<M extends DeviceSettingMethod>(
  id: string,
  method: M,
  ...args: Parameters<Methods[M]>
): Promise<ReturnType<Methods[M]>> {
  if (id) return (await call("linkedDevice", id, method, args)) as ReturnType<Methods[M]>;
  return await (call as (name: M, ...input: Parameters<Methods[M]>) => Promise<ReturnType<Methods[M]>>)(
    method,
    ...args,
  );
}
export async function applyTo(members: Environment[], work: (member: Environment) => Promise<unknown>) {
  const results = await Promise.allSettled(members.map(work));
  const failures = results.flatMap((result, i) =>
    result.status === "rejected"
      ? [members[i].label + ": " + (result.reason?.message ?? String(result.reason))]
      : [],
  );
  if (failures.length) throw Error(failures.join("\n"));
}
export function matches(source: CloudSource | DeviceMachine, candidate: CloudSource | DeviceMachine) {
  return source.id === candidate.id;
}
