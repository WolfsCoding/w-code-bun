import { deflateRawSync } from "node:zlib";

/** Packs files the way an extension is packed. The archive leaves out checksums of the entries. */
export function pack(files: Record<string, string>) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = deflateRawSync(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(content), 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(Buffer.byteLength(content), 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, name, data);
    directory.push(entry, name);
    offset += local.length + name.length + data.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, entries, end]);
}

export type Published = {
  /** Its publisher and name. */
  id: string;
  title: string;
  description?: string;
  downloads?: number;
  license?: string;
  themes?: { label?: string; uiTheme?: string; path: string }[];
  /** The files of the extension, by their path in it. */
  files?: Record<string, string | object>;
};

/** A stand-in for Open VSX that knows only `published`. */
export function openVsxFixture(published: Published[]) {
  const asked: string[] = [];
  let damaged = false;
  const packages = published.map((item) => {
    const [publisher, name] = item.id.split(".");
    const manifest = JSON.stringify({
      ...{ name, publisher, version: "1.2.0", license: item.license ?? "MIT" },
      repository: { url: `https://github.com/${publisher}/${name}.git` },
      contributes: item.themes ? { themes: item.themes } : { iconThemes: [{}] },
    });
    const files = Object.entries(item.files ?? {}).map(([path, content]) => [
      "extension/" + path,
      typeof content === "string" ? content : JSON.stringify(content),
    ]);
    const archive = pack({ "extension/package.json": manifest, ...Object.fromEntries(files) });
    return { ...item, publisher, name, manifest, archive };
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname, searchParams, origin } = new URL(request.url);
      asked.push(pathname + new URL(request.url).search);
      if (pathname === "/api/-/search") {
        const query = searchParams.get("query")!.toLowerCase();
        const found = packages.filter((item) => item.title.toLowerCase().includes(query));
        if (searchParams.get("sortBy") === "downloadCount")
          found.sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0));
        return Response.json({
          extensions: found.map(({ publisher, name, title, description, downloads }) => ({
            ...{ namespace: publisher, name, version: "1.2.0", displayName: title, description },
            downloadCount: downloads,
            files: { icon: `${origin}/api/${publisher}/${name}/1.2.0/file/icon.svg` },
          })),
        });
      }
      const item = packages.find((x) =>
        pathname.startsWith(`/api/${x.publisher}/${x.name}/1.2.0/file/`),
      );
      const file = pathname.split("/").at(-1);
      if (item && file === "package.json") return new Response(item.manifest);
      if (item && file === "icon.svg")
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path fill="#7a5cff" d="M0 0h8v8H0z"/><path fill="#ffb86c" d="M2 2h4v4H2z"/></svg>',
          { headers: { "Content-Type": "image/svg+xml" } },
        );
      if (item && file === item.id + "-1.2.0.vsix") return new Response(new Uint8Array(item.archive));
      if (item && file === item.id + "-1.2.0.sha256")
        return new Response(
          new Bun.CryptoHasher("sha256").update(damaged ? "other" : item.archive).digest("hex"),
        );
      return new Response(null, { status: 404 });
    },
  });
  return {
    origin: server.url.origin,
    asked,
    damage: (on: boolean) => void (damaged = on),
    stop: () => server.stop(true),
  };
}
