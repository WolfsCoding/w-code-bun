/**
 * Where releases are published and the key they are signed with. Updates are off while either is
 * empty. `apps/desktop/scripts/release.ts` makes the key pair and signs a release.
 */
export const release = {
  /** An https folder that holds the files of `artifacts/`, without a slash at its end. */
  feed: "",
  /** The public half of the signing key. The private half never enters this repository. */
  publicKey: "",
};
