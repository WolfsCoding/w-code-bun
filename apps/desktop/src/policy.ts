import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Updater } from "electrobun/main/updater";
import { MachinePolicy } from "@w-code/policy/read";
import { DesktopError } from "./nativeEffect";

/** Only a development build takes another policy file, to try one out. */
export const desktopPolicyLayer = Layer.unwrap(
  Effect.gen(function* () {
    const file = process.env.WCB_DEV_POLICY;
    if (!file) return MachinePolicy.layer();
    const { channel } = yield* Effect.tryPromise({
      try: () => Updater.getLocalInfo(),
      catch: DesktopError.from,
    });
    return MachinePolicy.layer(channel === "dev" ? { file } : undefined);
  }),
);

export function desktopPolicy() {
  return Effect.runPromise(
    Effect.map(MachinePolicy, ({ policy }) => policy).pipe(Effect.provide(desktopPolicyLayer)),
  );
}
