import { dlopen, toArrayBuffer } from "bun:ffi";

/** Puts the file itself on the Windows clipboard, as a copy in File Explorer does. */
export function copyFile(path: string) {
  const user = dlopen("user32.dll", {
    OpenClipboard: { args: ["ptr"], returns: "i32" },
    EmptyClipboard: { args: [], returns: "i32" },
    SetClipboardData: { args: ["u32", "ptr"], returns: "ptr" },
    CloseClipboard: { args: [], returns: "i32" },
  });
  const kernel = dlopen("kernel32.dll", {
    GlobalAlloc: { args: ["u32", "usize"], returns: "ptr" },
    GlobalLock: { args: ["ptr"], returns: "ptr" },
    GlobalUnlock: { args: ["ptr"], returns: "i32" },
    GlobalFree: { args: ["ptr"], returns: "ptr" },
  });
  try {
    // A DROPFILES header, then the paths, each ended by a zero, and one more zero.
    const header = 20;
    const drop = Buffer.concat([Buffer.alloc(header), Buffer.from(path + "\0\0", "utf16le")]);
    drop.writeUInt32LE(header, 0);
    drop.writeUInt32LE(1 /* wide characters */, 16);
    const memory = kernel.symbols.GlobalAlloc(2 /* GMEM_MOVEABLE */, drop.length);
    const place = memory && kernel.symbols.GlobalLock(memory);
    if (!place) throw Error("The file could not be copied.");
    new Uint8Array(toArrayBuffer(place, 0, drop.length)).set(drop);
    kernel.symbols.GlobalUnlock(memory);
    if (!user.symbols.OpenClipboard(null)) {
      kernel.symbols.GlobalFree(memory);
      throw Error("Another app is using the clipboard. Try again.");
    }
    user.symbols.EmptyClipboard();
    // From here on the memory belongs to the clipboard.
    const kept = user.symbols.SetClipboardData(15 /* CF_HDROP */, memory);
    user.symbols.CloseClipboard();
    if (!kept) {
      kernel.symbols.GlobalFree(memory);
      throw Error("The file could not be copied.");
    }
  } finally {
    user.close();
    kernel.close();
  }
}
