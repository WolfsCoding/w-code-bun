import { createHash } from "node:crypto";

export type SecretStore = {
  get: () => Promise<string | null>;
  set: (value: string) => Promise<void>;
  delete: () => Promise<void>;
};

/**
 * One entry per profile directory and kind in the operating system's credential store
 * (Windows Credential Manager, macOS Keychain, libsecret). Never the SQLite state.
 */
export function osSecrets(profile: string, kind = "connect"): SecretStore {
  const id = {
    service: "W Code Bun",
    name: kind + "-" + createHash("sha256").update(profile).digest("hex").slice(0, 16),
  };
  return {
    get: () => Bun.secrets.get(id),
    set: (value) => Bun.secrets.set({ ...id, value }),
    async delete() {
      await Bun.secrets.delete(id);
    },
  };
}

export function memorySecrets(value: string | null = null): SecretStore {
  return {
    get: async () => value,
    async set(next) {
      value = next;
    },
    async delete() {
      value = null;
    },
  };
}
