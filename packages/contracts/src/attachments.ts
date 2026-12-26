const MB = 1024 * 1024;

/** The limits of T3 Code for files that stay on this computer. */
export const attachLimits = {
  /** Files in one message. */
  count: 100,
  file: 2048 * MB,
  /** One image a provider sees, and all of a message. */
  image: 10 * MB,
  images: 80 * MB,
};

/** A name every file system takes, with the extension kept so an agent knows what it opens. */
export function fileName(name: string) {
  const base = name
    .split(/[\\/]/)
    .pop()!
    .replace(/[<>:"|?*\u0000-\u001f\u007f]/g, "_")
    .replace(/[. ]+$/, "");
  const extension = /\.[^.]{1,12}$/.exec(base)?.[0] ?? "";
  const short = base.slice(0, base.length - extension.length).slice(0, 80) + extension;
  return /^(con|prn|aux|nul|com\d|lpt\d)?(\.|$)/i.test(short) ? "_" + short : short;
}

/**
 * Which images fit into one message to Claude, by their size in bytes. Its API takes requests of
 * 32 MB, in which base64 adds a third. Of the others it gets the path only.
 */
export function fitClaude(sizes: number[]) {
  let room = 21 * MB;
  return sizes.map((size) => {
    if (size > room) return false;
    room -= size;
    return true;
  });
}
