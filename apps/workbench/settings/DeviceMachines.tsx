// The wording follows T3 Code's DeviceHostEditor.tsx. See NOTICE.md.
import { useState } from "react";
import { Plus, X } from "lucide-react";
import {
  maxDeviceMachines,
  validMachineName,
  validMachineTarget,
  type DeviceMachine,
} from "../../../packages/devices";
import { call } from "../app/api";
import { t } from "../i18n";
import { TextInput } from "./Controls";

type Check = { id: string; pending?: true; failed?: true; text: string };

export function DeviceMachines({
  machines,
  save,
}: {
  machines: DeviceMachine[];
  save: (machines: DeviceMachine[]) => void;
}) {
  // A new machine is saved once it has an address.
  const [draft, setDraft] = useState<DeviceMachine | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const rows = draft ? [...machines, draft] : machines;
  function change(index: number, next: DeviceMachine) {
    const named = { ...next, name: next.name || next.id.slice(0, 40) };
    if (index === machines.length && !next.id) return setDraft(next);
    if (index === machines.length) setDraft(null);
    save(rows.map((machine, at) => (at === index ? named : machine)));
  }
  function remove(index: number) {
    if (index === machines.length) return setDraft(null);
    save(machines.filter((_, at) => at !== index));
  }
  async function test(id: string) {
    const show = (check: Omit<Check, "id">) =>
      setChecks((old) => [...old.filter((other) => other.id !== id), { id, ...check }]);
    show({ pending: true, text: t("Testing connection…") });
    try {
      show({ text: await call("testDeviceMachine", id) });
    } catch (error) {
      show({ failed: true, text: error instanceof Error ? error.message : String(error) });
    }
  }
  return (
    <div className="pref-snooze pref-machines">
      {rows.map((machine, i) => {
        const label = machine.name || machine.id || t("New machine");
        const check = checks.find(({ id }) => id === machine.id);
        const taken = machines.filter((other) => other !== machine).map(({ id }) => id);
        return (
          <div role="group" aria-label={label} key={i}>
            <div className="pref-control">
              <TextInput
                label={t("Machine name")}
                placeholder={t("Name")}
                value={machine.name}
                check={(name) =>
                  validMachineName(name) || (!name && i === machines.length)
                    ? undefined
                    : t("Enter a name of up to 40 characters.")
                }
                save={(name) => change(i, { ...machine, name })}
              />
              <TextInput
                label={t("SSH address")}
                placeholder={t("user@host or SSH alias")}
                value={machine.id}
                check={(id) =>
                  !validMachineTarget(id)
                    ? t("Type an SSH address, such as ada@studio or ada@studio:2222.")
                    : taken.includes(id)
                      ? t("This machine is in the list already.")
                      : undefined
                }
                save={(id) => change(i, { ...machine, id })}
              />
              <button
                className="pref-action"
                disabled={!machine.id || check?.pending}
                onClick={() => void test(machine.id)}
              >
                {t("Test connection")}
              </button>
              <button
                aria-label={t("Remove {name}", { name: label })}
                data-tip={t("Remove")}
                onClick={() => remove(i)}
              >
                <X />
              </button>
            </div>
            {check && <p role={check.failed ? "alert" : "status"}>{check.text}</p>}
          </div>
        );
      })}
      {!draft && machines.length < maxDeviceMachines && (
        <button className="pref-action" onClick={() => setDraft({ id: "", name: "" })}>
          <Plus />
          {t("Add machine")}
        </button>
      )}
    </div>
  );
}
