// Browser-safe: what the user adds to and hides from the models that a CLI reports.
import type { AccountRef } from "./accounts";
import type { Model } from "./catalog";
import { findModel } from "./modelOptions";

/** A model the CLI does not list. `like` is the ID of a listed one whose options it has. */
export type CustomModel = { key: string; name: string; like?: string };
export type OwnModels = { customModels: CustomModel[]; hiddenModels: string[] };

export const modelKey = ({ provider, account }: AccountRef, id: string) =>
  provider + (account === undefined ? "" : "@" + account) + ":" + id;

/** The custom models of one account, by the ID its CLI takes. */
export function customModelsOf(ref: AccountRef, { customModels }: Pick<OwnModels, "customModels">) {
  const prefix = modelKey(ref, "");
  return customModels.flatMap(({ key, ...model }) =>
    key.startsWith(prefix) ? [{ id: key.slice(prefix.length), ...model }] : [],
  );
}

/** The models of an account as the app lists them. A hidden one stays known to its threads. */
export function withOwnModels(reported: Model[], ref: AccountRef, own: OwnModels): Model[] {
  const hidden = new Set(own.hiddenModels);
  return [
    ...reported.map((model) =>
      hidden.has(modelKey(ref, model.id)) ? { ...model, hidden: true } : model,
    ),
    ...customModelsOf(ref, own).flatMap(({ id, name, like }): Model[] => {
      // The CLI lists it by now.
      if (findModel(reported, id)) return [];
      const { legacy: _, ...options } = (like && findModel(reported, like)) || {};
      return [{ ...options, id, name, custom: true }];
    }),
  ];
}

/** Puts the models the user moved first, in their order. The others keep the one of the CLI. */
export function inOrder<T extends { id: string }>(
  models: readonly T[],
  ref: AccountRef,
  order: readonly string[],
) {
  const place = ({ id }: T) => {
    const at = order.indexOf(modelKey(ref, id));
    return at < 0 ? order.length : at;
  };
  return models.toSorted((a, b) => place(a) - place(b));
}

/** The model a thread runs when it names none. */
export const firstModel = (models: readonly Model[]) => {
  const reported = models.filter((model) => !model.custom);
  return reported.find((model) => !model.hidden) ?? reported[0];
};
