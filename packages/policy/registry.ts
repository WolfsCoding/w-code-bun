import { dlopen } from "bun:ffi";

const HKEY_LOCAL_MACHINE = -0x7ffffffen; // (LONG)0x80000002, sign-extended
const RRF_RT_REG_SZ = 0x2;
const RRF_SUBKEY_WOW6464KEY = 0x10000;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_UNSUPPORTED_TYPE = 1630;

const wide = (text: string) => Buffer.from(text + "\0", "utf16le");

/** A string value under HKLM. Undefined when the key or the value is missing, and an error for the rest. */
export function readMachineString(key: string, name: string) {
  const library = dlopen("advapi32.dll", {
    RegGetValueW: { args: ["i64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
  });
  const size = new Uint32Array(1);
  const get = (data: Uint8Array | null) => {
    const code = library.symbols.RegGetValueW(
      HKEY_LOCAL_MACHINE,
      wide(key),
      wide(name),
      RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY,
      null,
      data,
      size,
    );
    if (code === ERROR_UNSUPPORTED_TYPE) throw Error(`its ${name} value is not a string (REG_SZ)`);
    if (code !== 0 && code !== ERROR_FILE_NOT_FOUND)
      throw Error(`the registry cannot be read (Windows error ${code})`);
    return code === 0;
  };
  try {
    if (!get(null)) return;
    const data = Buffer.alloc(size[0]);
    if (!get(data)) return;
    return data.toString("utf16le", 0, size[0]).replace(/\0+$/, "");
  } finally {
    library.close();
  }
}
