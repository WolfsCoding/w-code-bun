import { getRandomValues, randomUUID } from "expo-crypto";

// Hermes has no Web Crypto. The tunnel's keys and every id come from the system's generator.
if (typeof globalThis.crypto?.getRandomValues !== "function")
  Object.defineProperty(globalThis, "crypto", { value: { getRandomValues, randomUUID } });
