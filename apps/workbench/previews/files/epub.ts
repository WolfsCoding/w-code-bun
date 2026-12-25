import { all, attr, decoded, kid, kids, parseXml, resolvePath, type Package } from "./package";

export type Book = { title: string; chapters: { path: string; title: string }[] };

/** The names that the contents of a book give its files. */
async function titlesOf(file: Package, path: string | undefined) {
  const titles = new Map<string, string>();
  const bytes = path ? await file.read(path).catch(() => undefined) : undefined;
  if (!path || !bytes) return titles;
  const page = parseXml(bytes, /\.ncx$/i.test(path) ? "application/xml" : "text/html").documentElement;
  const add = (target: string | undefined, title: string | null | undefined) => {
    const [name] = (target ?? "").split("#");
    const at = name && resolvePath(path, decoded(name));
    if (at && title?.trim() && !titles.has(at)) titles.set(at, title.trim().replace(/\s+/g, " "));
  };
  for (const point of all(page, "navPoint"))
    add(attr(kid(point, "content"), "src"), kid(point, "navLabel")?.textContent);
  for (const link of all(page, "a")) add(attr(link, "href"), link.textContent);
  return titles;
}

export async function readEpub(file: Package): Promise<Book> {
  // Books from shops are often encrypted. Some others only encrypt their fonts.
  const locked = await file.xml("META-INF/encryption.xml");
  if (locked && all(locked, "CipherReference").some((item) => /html?$/i.test(attr(item, "URI") ?? "")))
    throw Error("This book is protected and cannot be shown.");
  const container = await file.main("META-INF/container.xml");
  const path = attr(all(container, "rootfile")[0], "full-path") ?? "";
  const book = await file.main(path);
  const items = new Map(
    kids(kid(book, "manifest")).map((item) => [
      attr(item, "id"),
      { path: resolvePath(path, decoded(attr(item, "href") ?? "")), item },
    ]),
  );
  const find = (test: (item: Element) => boolean) =>
    [...items.values()].find(({ item }) => test(item))?.path;
  const contents =
    find((item) => /\bnav\b/.test(attr(item, "properties") ?? "")) ??
    find((item) => attr(item, "media-type") === "application/x-dtbncx+xml");
  const titles = await titlesOf(file, contents);
  return {
    title: kid(book, "metadata", "title")?.textContent.trim() ?? "",
    chapters: kids(kid(book, "spine"), "itemref").flatMap((entry, i) => {
      const chapter = items.get(attr(entry, "idref"))?.path;
      return chapter ? { path: chapter, title: titles.get(chapter) ?? `Chapter ${i + 1}` } : [];
    }),
  };
}

/** One chapter as safe HTML: no scripts, styles, forms or addresses that load by themselves. */
export async function readChapter(file: Package, path: string, urls: (blob: Blob) => string) {
  const [bytes, { default: purify }] = await Promise.all([file.read(path), import("dompurify")]);
  if (!bytes) throw Error("This chapter is missing from the book.");
  const { body } = parseXml(bytes, "text/html");
  // Covers are often a drawing with nothing but a picture in it.
  for (const image of all(body, "image")) {
    const plain = body.ownerDocument.createElement("img");
    plain.setAttribute("src", attr(image, "href") ?? "");
    (image.closest("svg") ?? image).replaceWith(plain);
  }
  const page =
    purify.sanitize(body, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "style",
        "form",
        "input",
        "button",
        "select",
        "textarea",
        "video",
        "audio",
        "picture",
        "source",
      ],
      FORBID_ATTR: ["style", "class", "srcset", "background"],
      // Names in a book stay apart from the ids of the workbench.
      SANITIZE_NAMED_PROPS: true,
      RETURN_DOM_FRAGMENT: true,
    }) ?? document.createDocumentFragment();
  await Promise.all(
    [...page.querySelectorAll("img")].map(async (image) => {
      const source = image.getAttribute("src") ?? "";
      image.removeAttribute("src");
      if (/^data:image\//i.test(source)) return image.setAttribute("src", source);
      if (/^[a-z][\w+.-]*:|^\/\//i.test(source)) return;
      const blob = await file.picture(resolvePath(path, decoded(source))).catch(() => undefined);
      if (blob) image.src = urls(blob);
    }),
  );
  for (const link of page.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href")!;
    if (/^(https?|mailto):/i.test(href)) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }
  return page;
}
