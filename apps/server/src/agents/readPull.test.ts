import { expect, test } from "bun:test";
import { patchesForAgent } from "./readPull";

test("a page of changes stays short, and one file can be read whole", () => {
  const files = Array.from({ length: 30 }, (_, i) => ({
    filename: `${i}.ts`,
    patch: "+x\n".repeat(9000),
  }));
  const read = patchesForAgent([...files, { filename: "logo.png", patch: undefined }]);
  expect(read).toHaveLength(31);
  expect(JSON.stringify(read).length).toBeLessThan(90_000);
  expect(read[0].patch).toEndWith("… 19000 more characters. Pass its name as `path` for all.");
  expect(patchesForAgent(files, "4.ts")).toEqual([files[4]]);
  expect(() => patchesForAgent(files, "gone.ts")).toThrow("not on this page");
});
