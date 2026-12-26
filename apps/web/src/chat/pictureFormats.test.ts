import { expect, test } from "bun:test";
import { convertedName, sentType } from "./pictureFormats";

test("pictures no provider takes are sent as one they take", () => {
  expect(sentType({ name: "IMG_1.HEIC", type: "" })).toBe("image/jpeg");
  expect(sentType({ name: "a.heif", type: "application/octet-stream" })).toBe("image/jpeg");
  expect(sentType({ name: "photo", type: "image/heic" })).toBe("image/jpeg");
  expect(sentType({ name: "a.avif", type: "image/avif" })).toBe("image/webp");
  expect(sentType({ name: "a.bmp", type: "image/bmp" })).toBe("image/webp");
  expect(sentType({ name: "a.png", type: "image/png" })).toBe("image/png");
  expect(sentType({ name: "a.heic", type: "text/plain" })).toBeUndefined();
  expect(sentType({ name: "a.svg", type: "image/svg+xml" })).toBeUndefined();
  expect(sentType({ name: "notes", type: "" })).toBeUndefined();
});

test("a picture without a type goes by its name", () => {
  expect(sentType({ name: "a.PNG", type: "" })).toBe("image/png");
  expect(sentType({ name: "a.jpg", type: "application/octet-stream" })).toBe("image/jpeg");
  expect(sentType({ name: "a.avif", type: "" })).toBe("image/webp");
  expect(sentType({ name: "a.svg", type: "" })).toBeUndefined();
});

test("a converted picture is named after its new type", () => {
  expect(convertedName("IMG_1.HEIC", "image/jpeg")).toBe("IMG_1.jpg");
  expect(convertedName("photo", "image/jpeg")).toBe("photo.jpg");
  expect(convertedName("shot.v2.avif", "image/webp")).toBe("shot.v2.webp");
});
