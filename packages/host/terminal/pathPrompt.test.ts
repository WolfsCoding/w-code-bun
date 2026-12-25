import { expect, test } from "bun:test";
import { pathPrompt } from "./pathPrompt";

function powershell(script: string) {
  const { stdout } = Bun.spawnSync([
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Restricted",
    "-Command",
    script,
  ]);
  return stdout.toString().split(/\r?\n/);
}

test.if(process.platform === "win32")("paths become chips that leave room to type", () => {
  const lines = powershell(`
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    ${pathPrompt}
    __WCode-FormatPathPrompt 'C:\\' 80
    __WCode-FormatPathPrompt '\\\\host\\share\\My Files' 80
    __WCode-FormatPathPrompt 'C:\\workspace\\project\\src' 32
    __WCode-FormatPathPrompt 'C:\\long-folder-name' 20
  `);
  expect(lines[0]).toContain("\x1b[48;2;117;170;255");
  expect(lines.slice(0, 4).map((line) => line.replace(/\x1b\[[\d;]*m/g, ""))).toEqual([
    "\ue0b6 C: \ue0b4 ❯ ",
    "\ue0b6 \\\\host \ue0b0 share \ue0b0 My Files \ue0b4 ❯ ",
    "\ue0b6 … \ue0b0 src \ue0b4 ❯ ",
    "\ue0b6 …-name \ue0b4 ❯ ",
  ]);
});
test.if(process.platform === "win32")("a prompt of the user's own stays", () => {
  expect(powershell(`function Global:Prompt { 'custom> ' }\n${pathPrompt}\nPrompt`)[0]).toBe("custom> ");
});
