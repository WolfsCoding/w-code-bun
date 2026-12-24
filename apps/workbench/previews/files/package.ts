import { openZip } from "./archive";
import type { Source } from "./source";

const damaged = () => Error("This file is damaged and cannot be shown.");

export function kids(node: Element | undefined, name?: string) {
  const found: Element[] = [];
  // Large sheets have millions of nodes. This is much faster than a copy of `children`.
  for (let child = node?.firstElementChild; child; child = child.nextElementSibling)
    if (!name || child.localName === name) found.push(child);
  return found;
}
/** Follows the first child of each name. */
export const kid = (node: Element | undefined, ...names: string[]) =>
  names.reduce<Element | undefined>((at, name) => kids(at, name)[0], node);
export const all = (node: Element, name: string) => [...node.getElementsByTagNameNS("*", name)];
/** An attribute by its name without the prefix, which each app chooses for itself. */
export function attr(node: Element | undefined, name: string) {
  const plain = node?.getAttribute(name);
  if (!node || typeof plain === "string") return plain ?? undefined;
  const { attributes } = node;
  for (let i = 0; i < attributes.length; i++)
    if (attributes[i].localName === name) return attributes[i].value;
}
/** The attribute that names a relationship. A plain `id` often stands next to it. */
export const relation = (node: Element, name = "id") =>
  [...node.attributes].find(
    (item) => item.localName === name && item.namespaceURI?.endsWith("/relationships"),
  )?.value ?? "";
/** Whether a switch such as `<b/>` is on. */
export const on = (node: Element | undefined) =>
  !!node && !["0", "false", "off", "none"].includes(attr(node, "val") ?? "1");

export function parseXml(bytes: Uint8Array, type: DOMParserSupportedType = "application/xml") {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  const page = new DOMParser().parseFromString(new TextDecoder(encoding).decode(bytes), type);
  if (type !== "text/html" && page.getElementsByTagName("parsererror").length) throw damaged();
  return page;
}
/** A path from a link. A wrong escape is taken as it stands. */
export function decoded(link: string) {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}
/** The path a link in the file at `from` leads to, inside of the package. */
export function resolvePath(from: string, target: string) {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.split("/"))
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  return parts.join("/");
}

const pictures = new Map(
  Object.entries({
    bmp: "image/bmp",
    gif: "image/gif",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    png: "image/png",
    svg: "image/svg+xml",
    webp: "image/webp",
  }),
);
export type Relations = Map<string, { target: string; external: boolean; type: string }>;
/** Office, OpenDocument and EPUB files are all ZIP archives with XML in them. */
export async function openPackage(source: Source) {
  const start = await source.read(0, 4);
  if (start[0] === 0xd0 && start[1] === 0xcf)
    throw Error("This file is protected with a password or in an older Office format.");
  const { entries, read } = await openZip(source);
  async function xml(path: string) {
    const bytes = await read(path, 30 * 1024 * 1024);
    return bytes && parseXml(bytes).documentElement;
  }
  return {
    entries,
    read,
    xml,
    async main(path: string) {
      const found = await xml(path);
      if (!found) throw damaged();
      return found;
    },
    async relations(path: string): Promise<Relations> {
      const at = path.lastIndexOf("/") + 1;
      const list = await xml(`${path.slice(0, at)}_rels/${path.slice(at)}.rels`);
      return new Map(
        kids(list).map((item) => {
          const target = attr(item, "Target") ?? "";
          const external = attr(item, "TargetMode") === "External";
          return [
            attr(item, "Id") ?? "",
            {
              external,
              target: external ? target : resolvePath(path, target),
              type: attr(item, "Type")?.split("/").at(-1) ?? "",
            },
          ];
        }),
      );
    },
    /** A picture the browser can draw. Metafiles from older Windows programs are not. */
    async picture(path: string) {
      const type = pictures.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase());
      const bytes = type ? await read(path) : undefined;
      return bytes && new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
    },
  };
}
export type Package = Awaited<ReturnType<typeof openPackage>>;
/** The part of an Office file that everything else hangs on. */
export async function mainPart(file: Package, usual: string) {
  const start = [...(await file.relations("")).values()];
  return start.find((item) => item.type === "officeDocument")?.target ?? usual;
}
