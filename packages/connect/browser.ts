// Adapted from W Code apps/electrobun/windows/Connect.cs.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { dlopen, ptr } from "bun:ffi";
import { join } from "node:path";
import type { BrowserCallback } from "./session";

const classes = "Software\\Classes";
const root = 0xffffffff80000000n; // HKEY_CLASSES_ROOT
const user = 0xffffffff80000001n; // HKEY_CURRENT_USER

function registry() {
  const { symbols, close } = dlopen("advapi32.dll", {
    RegOpenKeyExW: { args: ["u64", "ptr", "u32", "u32", "ptr"], returns: "i32" },
    RegCreateKeyExW: {
      args: ["u64", "ptr", "u32", "ptr", "u32", "u32", "ptr", "ptr", "ptr"],
      returns: "i32",
    },
    RegSetValueExW: { args: ["u64", "ptr", "u32", "u32", "ptr", "u32"], returns: "i32" },
    RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
    RegDeleteTreeW: { args: ["u64", "ptr"], returns: "i32" },
    RegCloseKey: { args: ["u64"], returns: "i32" },
  });
  // Native calls read these after ptr() returns, so keep them reachable.
  const strings: Buffer[] = [];
  const wide = (text: string) => {
    const data = Buffer.from(text + "\0", "utf16le");
    strings.push(data);
    return ptr(data);
  };
  const handle = new BigUint64Array(1);
  return {
    close,
    exists(hive: bigint, path: string) {
      if (symbols.RegOpenKeyExW(hive, wide(path), 0, 0x20019 /* KEY_READ */, ptr(handle)) !== 0)
        return false;
      symbols.RegCloseKey(handle[0]);
      return true;
    },
    /** A key that is gone when this Windows session ends. */
    create(path: string) {
      const disposition = new Uint32Array(1);
      const failed = symbols.RegCreateKeyExW(
        user,
        wide(path),
        0,
        null,
        1 /* REG_OPTION_VOLATILE */,
        0x2001f /* KEY_READ | KEY_WRITE */,
        null,
        ptr(handle),
        ptr(disposition),
      );
      return failed ? undefined : { key: handle[0], created: disposition[0] === 1 };
    },
    set(key: bigint, name: string, value: string) {
      const data = Buffer.from(value + "\0", "utf16le");
      return symbols.RegSetValueExW(key, wide(name), 0, 1 /* REG_SZ */, ptr(data), data.length) === 0;
    },
    read(path: string) {
      const data = Buffer.alloc(4096);
      const size = new Uint32Array([data.length]);
      const failed = symbols.RegGetValueW(
        user,
        wide(path),
        null,
        2 /* RRF_RT_REG_SZ */,
        null,
        ptr(data),
        ptr(size),
      );
      return failed ? undefined : data.toString("utf16le", 0, size[0] - 2);
    },
    remove: (path: string, name: string) => symbols.RegDeleteTreeW(user, wide(path + "\\" + name)),
    closeKey: (key: bigint) => symbols.RegCloseKey(key),
  };
}

/**
 * Clerk returns a browser sign-in to a w-code: link. While one sign-in waits, this user's
 * registry routes that link to `forwarder`, which posts it to the account server.
 * The key is volatile, so it never outlives the Windows session. Another install's
 * registration is left alone, and browser sign-in is then unavailable.
 */
export function browserCallback(forwarder: string, scheme = "w-code"): BrowserCallback | undefined {
  if (process.platform !== "win32") return;
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const base = classes + "\\" + scheme;
  const commandKey = base + "\\shell\\open\\command";
  const choice =
    "Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\" + scheme + "\\UserChoice";
  const taken = (reg: ReturnType<typeof registry>) =>
    reg.exists(root, scheme) || reg.exists(user, choice);
  let active = false;
  return {
    available() {
      if (active) return true;
      const reg = registry();
      try {
        return !taken(reg);
      } finally {
        reg.close();
      }
    },
    listen(port) {
      const reg = registry();
      const command = `"${process.execPath}" "${forwarder}" ${port} "%1"`;
      let released = false;
      function release() {
        if (released) return;
        released = true;
        active = false;
        try {
          // Leave a registration that another install made in the meantime.
          // Without a command the key is this function's own unfinished one.
          const current = reg.read(commandKey);
          if (current === undefined || current === command) reg.remove(classes, scheme);
        } finally {
          process.off("exit", release);
          reg.close();
        }
      }
      if (taken(reg)) {
        reg.close();
        return;
      }
      const key = reg.create(base);
      // Require a new key even if another instance raced the check above.
      if (!key?.created) {
        if (key) reg.closeKey(key.key);
        reg.close();
        return;
      }
      active = true;
      process.on("exit", release);
      const target = reg.create(commandKey);
      const ok =
        !!target &&
        reg.set(target.key, "", command) &&
        reg.set(key.key, "", "URL:W Connect") &&
        reg.set(key.key, "URL Protocol", "");
      if (target) reg.closeKey(target.key);
      reg.closeKey(key.key);
      if (ok) return release;
      release();
    },
    open(url) {
      Bun.spawn([join(system, "rundll32.exe"), "url.dll,FileProtocolHandler", url], {
        stdio: ["ignore", "ignore", "ignore"],
      }).unref();
    },
  };
}
