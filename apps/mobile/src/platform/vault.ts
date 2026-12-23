import * as SecureStore from "expo-secure-store";
import type { Vault } from "../core/computers";

// Readable only while the phone is unlocked, and in no backup or other device.
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export const vault: Vault = {
  get: (key) => SecureStore.getItemAsync(key, options),
  set: (key, value) => SecureStore.setItemAsync(key, value, options),
  remove: (key) => SecureStore.deleteItemAsync(key, options),
};
