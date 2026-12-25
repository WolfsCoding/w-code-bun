import { renderMarkdown } from ".";

const upload =
  /^https:\/\/github\.com\/(?:user-attachments\/assets\/[\w-]+|([\w.-]+\/[\w.-]+)\/assets\/\d+\/[\w-]+)$/;
const signed =
  /<img\b[^>]*\ssrc="(https:\/\/private-user-images\.githubusercontent\.com\/[^"]*[?&](?:amp;)?jwt=[^"]*)"/;

/**
 * An address that shows an image uploaded to a private repository, for about five minutes. GitHub
 * puts one into the text it renders, so the sign-in never leaves `gh`. Adapted from T3 Code's
 * gitHubMediaFetch.ts.
 */
export async function signedUpload(repository: string, url: string) {
  const found = typeof url === "string" && upload.exec(url);
  if (!found) throw Error("This image is not an upload to GitHub.");
  // An older upload names the repository it belongs to.
  const html = await renderMarkdown(found[1] ?? repository, `![](${url})`);
  const address = signed.exec(html)?.[1];
  if (!address) throw Error("GitHub does not show this image.");
  return address.replaceAll("&amp;", "&");
}
