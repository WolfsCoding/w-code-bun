// Copies the file given in a window station of its own, whose clipboard nobody else sees, and prints
// what is on it then.
import { dlopen, ptr } from "bun:ffi";
import { copyFile } from "./copyFile";

const user = dlopen("user32.dll", {
  CreateWindowStationW: { args: ["ptr", "u32", "u32", "ptr"], returns: "ptr" },
  SetProcessWindowStation: { args: ["ptr"], returns: "i32" },
  OpenClipboard: { args: ["ptr"], returns: "i32" },
  GetClipboardData: { args: ["u32"], returns: "ptr" },
  CloseClipboard: { args: [], returns: "i32" },
}).symbols;
const shell = dlopen("shell32.dll", {
  DragQueryFileW: { args: ["ptr", "u32", "ptr", "u32"], returns: "u32" },
}).symbols;

const station = user.CreateWindowStationW(null, 0, 0x37f /* WINSTA_ALL_ACCESS */, null);
if (!station || !user.SetProcessWindowStation(station)) throw Error("No window station");
copyFile(process.argv[2]);
if (!user.OpenClipboard(null)) throw Error("No clipboard");
const drop = user.GetClipboardData(15 /* CF_HDROP */);
const name = Buffer.alloc(2048);
const count = shell.DragQueryFileW(drop, 0xffffffff, null, 0);
const length = shell.DragQueryFileW(drop, 0, ptr(name), name.length / 2);
console.log(JSON.stringify({ count, path: name.toString("utf16le", 0, length * 2) }));
user.CloseClipboard();
