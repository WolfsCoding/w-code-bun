/** What a language service asks of a workspace. Paths use forward slashes from its root. */
export type SourceRequest = {
  read?: string[];
  /** Folders to list, one level each. */
  list?: string[];
  /** Folders to list with every folder below, leaving out node_modules and .git. */
  tree?: string[];
  /** Files and folders whose stamps tell if they changed. */
  stat?: string[];
};
export type SourceFolder = { files: string[]; folders: string[]; stamp: string };
/**
 * Null stands for an entry that is missing or unreadable. A requested entry that is absent
 * did not fit in this reply and can be asked for again.
 */
export type SourceReply = {
  files: Record<string, { text: string; stamp: string } | null>;
  folders: Record<string, SourceFolder | null>;
  stamps: Record<string, string | null>;
};
