import { File, FileMode } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as Images from "expo-image-picker";
import type { FilePicker, Picked } from "../core/files";

const jpeg = { format: SaveFormat.JPEG, compress: 0.9 };

function fileAt(uri: string, name: string, image?: string): Picked {
  const file = new File(uri);
  return {
    name,
    size: file.size,
    image,
    async read(offset, length) {
      const handle = file.open(FileMode.ReadOnly);
      try {
        handle.offset = offset;
        return await handle.readBytes(length);
      } finally {
        handle.close();
      }
    },
  };
}
async function scaled(uri: string, width: number, height: number, edge: number, base64 = false) {
  const work = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > edge) work.resize(width > height ? { width: edge } : { height: edge });
  return (await work.renderAsync()).saveAsync({ ...jpeg, base64 });
}
/** Photos of a phone are often HEIC, which no provider takes, so all but animations become JPEG. */
async function photo(asset: Images.ImagePickerAsset, resize: boolean): Promise<Picked> {
  const { uri, width, height, mimeType = "" } = asset;
  const name = asset.fileName ?? "photo.jpg";
  const small = await scaled(uri, width, height, 160, true);
  const preview = "data:image/jpeg;base64," + small.base64;
  if (mimeType === "image/gif") return fileAt(uri, name, preview);
  const sent = await scaled(uri, width, height, resize ? 2000 : Infinity);
  return fileAt(sent.uri, name.replace(/\.\w+$/, "") + ".jpg", preview);
}
const photosOf = async ({ assets }: Images.ImagePickerResult, resize: boolean) => {
  const picked: Picked[] = [];
  // One after the other, since each is in memory while it is drawn.
  for (const asset of assets ?? []) picked.push(await photo(asset, resize));
  return picked;
};

export const files: FilePicker = {
  // The system's own picker, which shows the app only what is picked and asks for no permission.
  photos: async (resize) =>
    photosOf(
      await Images.launchImageLibraryAsync({
        mediaTypes: "images",
        allowsMultipleSelection: true,
        quality: 1,
      }),
      resize,
    ),
  async camera(resize) {
    const { granted } = await Images.requestCameraPermissionsAsync();
    if (!granted) throw Error("The camera is off for W Code in this phone's settings.");
    return photosOf(await Images.launchCameraAsync({ mediaTypes: "images", quality: 1 }), resize);
  },
  async files() {
    const { result } = await File.pickFileAsync({ multipleFiles: true });
    return (result ?? []).map((file) => fileAt(file.uri, file.name));
  },
};
