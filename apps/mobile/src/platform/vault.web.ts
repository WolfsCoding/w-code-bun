import type { Vault } from "../core/computers";

// Browsers have no secure storage. This exists to check the interface, see apps/mobile/scripts/checks/mobile.ts.
export const vault: Vault = {
  get: async (key) => sessionStorage.getItem(key),
  set: async (key, value) => sessionStorage.setItem(key, value),
  remove: async (key) => sessionStorage.removeItem(key),
};
