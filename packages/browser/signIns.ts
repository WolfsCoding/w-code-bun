import { Database } from "bun:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import type { SignInProfile, SignInSite } from "./types";

// Firefox and its relatives keep cookies readable for their user. Chrome, Edge and other Chromium
// browsers lock theirs to themselves, and getting around that is not something this app does.
function sources(): [name: string, folder: string][] {
  const { env, platform } = process;
  if (env.WCB_FIREFOX_PROFILES) return [["Firefox", env.WCB_FIREFOX_PROFILES]];
  const home = homedir();
  if (platform === "win32")
    return env.APPDATA
      ? [
          ["Firefox", join(env.APPDATA, "Mozilla/Firefox")],
          ["Zen", join(env.APPDATA, "zen")],
        ]
      : [];
  if (platform === "darwin")
    return [
      ["Firefox", join(home, "Library/Application Support/Firefox")],
      ["Zen", join(home, "Library/Application Support/zen")],
    ];
  return [
    ["Firefox", join(home, ".mozilla/firefox")],
    ["Firefox", join(home, "snap/firefox/common/.mozilla/firefox")],
    ["Zen", join(home, ".zen")],
  ];
}

/** The profiles a profiles.ini names. Its [Install…] sections only repeat one of them. */
export function parseProfiles(ini: string, root: string) {
  return ini.split(/^(?=\[)/m).flatMap((section) => {
    if (!/^\[Profile\d+\]/i.test(section)) return [];
    const field = (name: string) => new RegExp(`^${name}=(.*)$`, "im").exec(section)?.[1].trim();
    const path = field("Path");
    if (!path || (field("IsRelative") !== "0" && (isAbsolute(path) || path.split("/").includes(".."))))
      return [];
    return [
      { name: field("Name") || basename(path), folder: isAbsolute(path) ? path : join(root, path) },
    ];
  });
}

/** The profiles that hold cookies. Only their list is read, not what is in them. */
export const signInProfiles = (): SignInProfile[] =>
  sources().flatMap(([browser, root]) => {
    const ini = join(root, "profiles.ini");
    if (!existsSync(ini)) return [];
    return parseProfiles(readFileSync(ini, "utf8"), root)
      .filter(({ folder }) => existsSync(join(folder, "cookies.sqlite")))
      .map(({ name, folder }) => ({ id: folder, name: `${browser} · ${name}` }));
  });

type Row = {
  host: string;
  name: string;
  value: string;
  path: string;
  expiry: number;
  isSecure: number;
  isHttpOnly: number;
  sameSite: number | null;
  rawSameSite?: number | null;
};
/**
 * Reads the cookies of a listed profile. The file is loaded into memory and opened there, so the
 * other browser's files are never locked or written, and no copy of a sign-in is left on disk.
 */
function read(profile: string) {
  // The id comes from a window, so it is only good if it is one of those just listed.
  if (!signInProfiles().some(({ id }) => id === profile)) throw Error("This profile is not there.");
  const file = join(profile, "cookies.sqlite");
  const log = statSync(file + "-wal", { throwIfNoEntry: false });
  if (log?.size) throw Error("Close the other browser first, so it finishes writing its cookies.");
  const image = readFileSync(file);
  // Marks the image as one without a write-ahead log, which a database in memory cannot have.
  image[18] = image[19] = 1;
  const db = Database.deserialize(image, true);
  try {
    const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
    // Other origin attributes are containers, private windows and partitions: other sessions.
    const rows = db.query("SELECT * FROM moz_cookies WHERE originAttributes = ''").all() as Row[];
    return { version, rows };
  } finally {
    db.close();
  }
}

/** Groups hosts the way a person thinks of a site: accounts.example.co.uk is example.co.uk. */
export function siteName(host: string) {
  const name = host.replace(/^\./, "").toLowerCase();
  const labels = name.split(".");
  if (/^[\d.]+$/.test(name) || name.includes(":")) return name;
  const country = labels.at(-1)!.length === 2 && (labels.at(-2)?.length ?? 9) <= 3;
  return labels.slice(country ? -3 : -2).join(".");
}

export function signInSites(profile: string): SignInSite[] {
  const sites = Map.groupBy(read(profile).rows, ({ host }) => siteName(host));
  return [...sites]
    .map(([site, rows]) => ({ site, cookies: rows.length }))
    .sort((a, b) => a.site.localeCompare(b.site));
}

/** The cookies of the chosen sites, as Chromium's Storage.setCookies takes them. */
export function signInCookies(profile: string, sites: string[]) {
  const { version, rows } = read(profile);
  return rows
    .filter(({ host }) => sites.includes(siteName(host)))
    .map((row) => {
      const secure = row.isSecure === 1;
      // Some versions wrote Lax for a cookie that never said so, and kept its own word beside it.
      const unsaid = row.sameSite === null || (row.sameSite === 1 && row.rawSameSite === 0);
      const sameSite = unsaid ? undefined : ["None", "Lax", "Strict"][row.sameSite!];
      return {
        name: row.name,
        value: row.value,
        url: `${secure ? "https" : "http"}://${row.host.replace(/^\./, "")}${row.path}`,
        // Without a domain the cookie stays with its one host, as it was.
        ...(row.host.startsWith(".") ? { domain: row.host } : {}),
        path: row.path,
        secure,
        httpOnly: row.isHttpOnly === 1,
        ...(sameSite ? { sameSite } : {}),
        // Schema 16 went from seconds to milliseconds.
        ...(row.expiry > 0 ? { expires: version >= 16 ? row.expiry / 1000 : row.expiry } : {}),
      };
    });
}
