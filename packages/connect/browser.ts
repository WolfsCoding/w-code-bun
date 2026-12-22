// Adapted from W Code apps/electrobun/windows/Connect.cs.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { dlopen, ptr } from "bun:ffi";
import { join } from "node:path";
import type { BrowserCallback } from "./session";

const classes = "Software\\Classes";
const scheme = "w-code";
const commandKey = scheme + "\\shell\\open\\command";

/**
 * Clerk returns a browser sign-in to a w-code: link. While one sign-in waits, this user's
 * registry routes that link to `forwarder`, which posts it to the account server.
 * The key is volatile, so it never outlives the Windows session. Another install's
 * registration is left alone, and browser sign-in is then unavailable.
 */
export function browserCallback(forwarder: string): BrowserCallback | undefined {
  if (process.platform !== "win32") return;
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  function listen(port: number) {
    const { symbols: reg, close } = dlopen("advapi32.dll", {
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
    const root = 0xffffffff80000000n; // HKEY_CLASSES_ROOT
    const user = 0xffffffff80000001n; // HKEY_CURRENT_USER
    const read = 0x20019; // KEY_READ
    const handle = new BigUint64Array(1);
    const exists = (hive: bigint, path: string) => {
      if (reg.RegOpenKeyExW(hive, wide(path), 0, read, ptr(handle)) !== 0) return false;
      reg.RegCloseKey(handle[0]);
      return true;
    };
    const create = (path: string) => {
      const disposition = new Uint32Array(1);
      // REG_OPTION_VOLATILE, KEY_READ | KEY_WRITE.
      const failed = reg.RegCreateKeyExW(
        user,
        wide(classes + "\\" + path),
        0,
        null,
        1,
        0x2001f,
        null,
        ptr(handle),
        ptr(disposition),
      );
      return failed ? undefined : { key: handle[0], created: disposition[0] === 1 };
    };
    const set = (key: bigint, name: string, value: string) => {
      const data = Buffer.from(value + "\0", "utf16le");
      return reg.RegSetValueExW(key, wide(name), 0, 1 /* REG_SZ */, ptr(data), data.length) === 0;
    };
    const command = `"${process.execPath}" "${forwarder}" ${port} "%1"`;
    let released = false;
    function release() {
      if (released) return;
      released = true;
      try {
        // Leave a registration that another install made in the meantime.
        const data = Buffer.alloc(4096);
        const size = new Uint32Array([data.length]);
        const found = reg.RegGetValueW(
          user,
          wide(classes + "\\" + commandKey),
          null,
          2 /* RRF_RT_REG_SZ */,
          null,
          ptr(data),
          ptr(size),
        );
        // Without a command the key is this function's own unfinished one.
        if (found !== 0 || data.toString("utf16le", 0, size[0] - 2) === command)
          reg.RegDeleteTreeW(user, wide(classes + "\\" + scheme));
      } finally {
        process.off("exit", release);
        close();
      }
    }
    const choice =
      "Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\" + scheme + "\\UserChoice";
    if (exists(root, scheme) || exists(user, choice)) {
      close();
      return;
    }
    const base = create(scheme);
    // Require a new key even if another instance raced the check above.
    if (!base?.created) {
      if (base) reg.RegCloseKey(base.key);
      close();
      return;
    }
    process.on("exit", release);
    const target = create(commandKey);
    const ok =
      !!target &&
      set(target.key, "", command) &&
      set(base.key, "", "URL:W Connect") &&
      set(base.key, "URL Protocol", "");
    if (target) reg.RegCloseKey(target.key);
    reg.RegCloseKey(base.key);
    if (ok) return release;
    release();
  }
  return {
    listen,
    open(url) {
      Bun.spawn([join(system, "rundll32.exe"), "url.dll,FileProtocolHandler", url], {
        stdio: ["ignore", "ignore", "ignore"],
      }).unref();
    },
  };
}
