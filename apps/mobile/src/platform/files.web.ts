import type { FilePicker, Picked } from "../core/files";

// Stands in for the phone's pickers while the interface is checked, see apps/mobile/scripts/checks/mobile.ts.
const choose = (accept: string) =>
  new Promise<File[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = accept;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });
async function draw(image: ImageBitmap, edge: number, type: string) {
  const scale = Math.min(1, edge / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(type, 0.9);
}
const picked = (file: File, image?: string): Picked => ({
  name: file.name,
  size: file.size,
  image,
  read: async (offset, length) =>
    new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
});
async function photos() {
  const all = await choose("image/*");
  return Promise.all(
    all.map(async (file) => picked(file, await draw(await createImageBitmap(file), 160, "image/jpeg"))),
  );
}
export const files: FilePicker = {
  photos,
  camera: photos,
  files: async () => (await choose("")).map((file) => picked(file)),
};
