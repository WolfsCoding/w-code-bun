import { expect, test } from "bun:test";
import type { Attachment } from "../../../packages/protocol";
import {
  addAttachments,
  attachedFolders,
  attachmentLabel,
  attachmentPrompt,
  detectSecret,
} from "./attachments";

const folder: Attachment = { name: "C:\\code\\lib", folder: true };
const secret: Attachment = { name: "API_KEY", secret: "C:\\profile\\secrets\\ab12" };
const file: Attachment = { name: "API_KEY", text: "notes" };

test("the provider reads a folder's path and where a secret is, and the message only names them", () => {
  expect(attachmentPrompt(folder)).toBe("Attached folder: `C:\\code\\lib`");
  expect(attachmentPrompt(secret)).toBe(
    "API_KEY (saved in `C:\\profile\\secrets\\ab12`; read it inside commands and never print it)",
  );
  expect(attachmentPrompt(file)).toBe('Attached file "API_KEY":\nnotes');
  expect(attachmentPrompt({ name: "a.png", image: "data:image/png;base64,AA" })).toBeUndefined();
  expect([folder, secret, file].map(attachmentLabel)).toEqual([
    "C:\\code\\lib (folder)",
    "API_KEY (secret)",
    "API_KEY",
  ]);
  expect(attachedFolders({ attachments: [file, folder, secret] })).toEqual([folder.name]);
  expect(attachedFolders({})).toEqual([]);
});

test("a folder is attached once and a secret replaces the one with its name", () => {
  const next = { ...secret, secret: "C:\\profile\\secrets\\cd34" };
  expect(addAttachments([folder, secret, file], [folder, next])).toEqual([file, folder, next]);
  expect(addAttachments([file], [file])).toEqual([file, file]);
});

test("an element with a picture on the host still says what it is", () => {
  const picked = { name: "button · Save", text: "<button>", image: "data:", file: "C:\\copies\\a.png" };
  expect(attachmentPrompt(picked)).toBe(
    '[Attached image "button · Save" is saved at: C:\\copies\\a.png]\nAttached file "button · Save":\n<button>',
  );
});

test("a paste that is one API key is a secret, and other text is not", () => {
  const github = "ghp_" + "aB3dEFgh".repeat(4) + "aB3d";
  expect(detectSecret(github)).toEqual({ name: "GITHUB_TOKEN", value: github });
  expect(detectSecret(` export DEPLOY_TOKEN="${github}" # ci\n`)).toEqual({
    name: "DEPLOY_TOKEN",
    value: github,
  });
  for (const text of [
    "",
    "Use " + github,
    "VITE_TOKEN=" + github,
    "API_KEY=changeme",
    "ghp_" + "a".repeat(36),
    github + "\n" + github,
  ])
    expect(detectSecret(text)).toBeUndefined();
});
