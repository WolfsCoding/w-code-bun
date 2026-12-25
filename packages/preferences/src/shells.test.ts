import { expect, test } from "bun:test";
import { joinArgs, splitArgs, validShells } from "./shells";

test("arguments split at spaces outside of quotes", () => {
  expect(splitArgs(`--login  -i`)).toEqual(["--login", "-i"]);
  expect(splitArgs(`-c "echo 'a b'" --rcfile='C:\\My Files\\rc' ""`)).toEqual([
    "-c",
    "echo 'a b'",
    "--rcfile=C:\\My Files\\rc",
    "",
  ]);
  expect(splitArgs("")).toEqual([]);
  expect(splitArgs(`-c "echo`)).toBeUndefined();
});
test("joined arguments split into the same ones", () => {
  const args = ["-c", "a b", "", `say "hi"`, "it's", `"a" 'b'`, "C:\\x"];
  expect(joinArgs(args.slice(0, 3))).toBe(`-c "a b" ""`);
  expect(splitArgs(joinArgs(args))).toEqual(args);
});
test("a shell needs a name of its own and a full path", () => {
  const shell = { name: "Fish", path: "/usr/bin/fish", args: "" };
  expect(validShells([shell, { name: "Nu", path: "C:\\Tools\\nu.exe", args: "-l" }])).toBeTrue();
  for (const wrong of [
    [shell, shell],
    [{ ...shell, name: "" }],
    [{ ...shell, name: " Fish" }],
    [{ ...shell, path: "fish" }],
    [{ ...shell, path: "./fish" }],
    [{ ...shell, path: "C:fish.exe" }],
    [{ ...shell, args: "-c 'open" }],
    [{ ...shell, args: "a\nb" }],
    [{ ...shell, env: {} }],
    [{ name: "Fish", path: "/usr/bin/fish" }],
    [null],
    shell,
  ])
    expect(validShells(wrong)).toBeFalse();
});
