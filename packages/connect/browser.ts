// Adapted from W Code apps/electrobun/windows/Connect.cs.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { dlopen, ptr } from "bun:ffi";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserCallback } from "./session";

const user = 0xffffffff80000001n; // HKEY_CURRENT_USER

function windows() {
  const registry = dlopen("advapi32.dll", {
    RegSetKeyValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
    RegDeleteTreeW: { args: ["u64", "ptr"], returns: "i32" },
  });
  const shell = dlopen("shlwapi.dll", {
    AssocQueryStringW: { args: ["u32", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
  });
  // Native calls read these after ptr() returns, so keep them reachable.
  const strings: Buffer[] = [];
  const wide = (text: string) => {
    const data = Buffer.from(text + "\0", "utf16le");
    strings.push(data);
    return ptr(data);
  };
  return {
    close() {
      registry.close();
      shell.close();
    },
    /** Creates the key if needed. It outlives the Windows session. */
    set(path: string, name: string, value: string) {
      const data = Buffer.from(value + "\0", "utf16le");
      return (
        registry.symbols.RegSetKeyValueW(
          user,
          wide(path),
          wide(name),
          1 /* REG_SZ */,
          ptr(data),
          data.length,
        ) === 0
      );
    },
    remove: (path: string) => registry.symbols.RegDeleteTreeW(user, wide(path)),
    /** The command Windows runs for a link of this scheme, after the user's default-app choice. */
    handler(scheme: string) {
      const data = Buffer.alloc(8192);
      const length = new Uint32Array([data.length / 2]);
      const failed = shell.symbols.AssocQueryStringW(
        0x1000 /* ASSOCF_IS_PROTOCOL */,
        1 /* ASSOCSTR_COMMAND */,
        wide(scheme),
        null,
        ptr(data),
        ptr(length),
      );
      return failed ? undefined : data.toString("utf16le", 0, (length[0] - 1) * 2);
    },
  };
}

/**
 * Clerk returns a browser sign-in to a w-code: link. This app owns those links for the user:
 * Windows starts `forwarder` for each one, whether or not the app is running. While a sign-in
 * waits, `waiting` holds the account server's port and the forwarder posts the link there.
 */
export function browserCallback(
  forwarder: string,
  waiting: string,
  scheme = "w-code",
): BrowserCallback | undefined {
  if (process.platform !== "win32") return;
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const base = "Software\\Classes\\" + scheme;
  // Bun loads bunfig.toml, tsconfig.json and .env from the working folder before the script,
  // and a link's working folder is its opener's. --cwd leaves that folder first.
  const home = `"--cwd=${dirname(forwarder)}"`;
  const command = `"${process.execPath}" ${home} "${forwarder}" "${waiting}" "%1"`;
  /** Replaces whatever another app registered. False when Windows still sends the links elsewhere. */
  function register() {
    const os = windows();
    try {
      if (os.handler(scheme) === command) return true;
      os.remove(base);
      return (
        os.set(base, "", "URL:W Connect") &&
        os.set(base, "URL Protocol", "") &&
        os.set(base + "\\shell\\open\\command", "", command) &&
        // A default app the user chose for the scheme outranks this key, and Windows guards that choice.
        os.handler(scheme) === command
      );
    } finally {
      os.close();
    }
  }
  const release = () => rmSync(waiting, { force: true });
  // A sign-in that was waiting when the app last died.
  release();
  register();
  return {
    available: register,
    listen(port) {
      if (!register()) return;
      writeFileSync(waiting, String(port));
      return release;
    },
    open(url) {
      Bun.spawn([join(system, "rundll32.exe"), "url.dll,FileProtocolHandler", url], {
        stdio: ["ignore", "ignore", "ignore"],
      }).unref();
    },
  };
}
