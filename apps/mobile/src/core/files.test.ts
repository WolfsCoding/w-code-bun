import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { attachLimits } from "@w-code/contracts/attachments";
import { attachTo, changeDraft, draftOf, dropDraft } from "./drafts";
import { attachFiles, makeUploads, type AttachmentTarget, type Picked } from "./files";

const picked = (name: string, bytes: Uint8Array<ArrayBuffer>, image?: string): Picked => ({
  name,
  size: bytes.length,
  image,
  read: async (start, length) => bytes.slice(start, start + length),
});
const text = (name: string, value: string) => picked(name, new TextEncoder().encode(value));

test("cancelling an adapter batch suppresses late progress and never starts another file", async () => {
  const pending = Promise.withResolvers<string>();
  const stop = new AbortController();
  const progress: number[] = [];
  let report!: (sent: number) => void;
  let uploads = 0;
  const target: AttachmentTarget = {
    upload(_file, _part, advance) {
      uploads++;
      report = advance;
      return pending.promise;
    },
  };
  const file = picked("test.jpg", Uint8Array.of(1), "preview");
  const send = () =>
    attachFiles(target, [file, file], [], (part) => progress.push(part), stop.signal).then(
      () => "finished",
      () => "interrupted",
    );
  const result = send();
  stop.abort();
  expect(await result).toBe("interrupted");
  report(1);
  pending.resolve("/ignored");
  expect(await send()).toBe("interrupted");
  expect(progress).toEqual([]);
  expect(uploads).toBe(1);
});

test("a failed file leaves the remaining image and file allowances for later picks", async () => {
  const uploaded: string[] = [];
  const progress: number[] = [];
  const target: AttachmentTarget = {
    async upload(file, part, advance) {
      expect(part).toBe(2 * 1024 * 1024);
      uploaded.push(file.name);
      advance(1);
      if (file.name === "failed") throw Error("offline");
      return "/saved/" + file.name;
    },
  };
  const current = Array.from({ length: attachLimits.count - 2 }, () => ({ name: "existing" }));
  const image = (name: string) => picked(name, Uint8Array.of(1, 2), "preview");
  const result = await attachFiles(
    target,
    [
      { ...image("large"), size: attachLimits.file + 1 },
      image("failed"),
      image("fits"),
      image("copy"),
      image("extra"),
    ],
    [{ name: "existing", size: attachLimits.images - 2, image: "preview" }, ...current.slice(1)],
    (value) => progress.push(value),
  );
  expect(result.added).toEqual([
    { name: "fits", file: "/saved/fits", image: "preview", size: 2 },
    { name: "copy", file: "/saved/copy", size: 2 },
  ]);
  expect(result.failed).toEqual([
    "large: Attach files up to 2 GB each.",
    "failed: offline",
    `extra: Attach up to ${attachLimits.count} files to one message.`,
  ]);
  expect(uploaded).toEqual(["failed", "fits", "copy"]);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(progress.at(-1)).toBe(1);
});

test("invalid UTF-8 and NUL bytes stay binary, and inline text spends only the available room", async () => {
  const copied: string[] = [];
  const target: AttachmentTarget = {
    async upload({ name }) {
      copied.push(name);
      return "/" + name;
    },
  };
  const result = await attachFiles(
    target,
    [
      picked("invalid", Uint8Array.of(0xff)),
      picked("nul", Uint8Array.of(0)),
      text("inline", "ok"),
      text("overflow", "x"),
    ],
    [{ name: "old", text: "x".repeat(119998) }],
  );
  expect(result.failed).toEqual([]);
  expect(result.added[2]).toEqual({ name: "inline", text: "ok" });
  expect(copied).toEqual(["invalid", "nul", "overflow"]);
});

test("multipart uploads advance by bytes read, stop on a short source and send an empty file once", async () => {
  const writes: [URLSearchParams, number[]][] = [];
  const { upload } = makeUploads((query, bytes) =>
    Effect.sync(() => {
      writes.push([new URLSearchParams(query), [...bytes]]);
      return "/saved";
    }),
  );
  const progress: number[] = [];
  const file = picked("test +.bin", Uint8Array.of(1, 2, 3));
  const failure = await Effect.runPromise(
    upload({ ...file, size: 4 }, 2, (sent) => progress.push(sent)).pipe(Effect.flip),
  );
  expect(failure.message).toBe("This file could not be read.");
  expect(writes.map(([query, bytes]) => [query.get("offset"), bytes])).toEqual([
    ["0", [1, 2]],
    ["2", [3]],
  ]);
  expect(writes[0][0].get("upload")).toBe(writes[1][0].get("upload"));
  expect(writes[0][0].get("name")).toBe(file.name);
  expect(progress).toEqual([2, 3]);
  expect(await Effect.runPromise(upload(text("empty", ""), 2, () => {}))).toBe("/saved");
  expect(writes).toHaveLength(3);
  expect(writes[2][1]).toEqual([]);
  expect(writes[2][0].get("upload")).not.toBe(writes[0][0].get("upload"));
});

test("draft picker cancellation and failure release the draft for the next partial batch", async () => {
  const key = crypto.randomUUID();
  const target = {
    upload: async () => {
      throw Error("upload failed");
    },
  };
  changeDraft(key, { text: "unsent", files: [{ name: "old" }] });
  try {
    await attachTo(key, target, async () => []);
    expect(draftOf(key)).toMatchObject({ problem: "", files: [{ name: "old" }] });
    await attachTo(key, target, async () => {
      throw Error("camera denied");
    });
    expect(draftOf(key).problem).toBe("camera denied");
    await attachTo(key, target, async () => [picked("binary", Uint8Array.of(0)), text("note", "hello")]);
    expect(draftOf(key)).toEqual({
      text: "unsent",
      files: [{ name: "old" }, { name: "note", text: "hello" }],
      copying: undefined,
      problem: "binary: upload failed",
    });
  } finally {
    dropDraft(key);
  }
});

test("a discarded picker cannot overwrite a replacement draft or start an upload", async () => {
  const key = crypto.randomUUID();
  const picker = Promise.withResolvers<Picked[]>();
  const target = { upload: async () => "/ignored" };
  let starts = 0;
  const pick = () => {
    starts++;
    return picker.promise;
  };
  const first = attachTo(key, target, pick);
  await attachTo(key, target, pick);
  expect(starts).toBe(1);
  dropDraft(key);
  changeDraft(key, { text: "new" });
  picker.resolve([text("ignored", "late")]);
  await first;
  expect(draftOf(key)).toEqual({ text: "new", files: [], problem: "" });
  dropDraft(key);
});
