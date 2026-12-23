const loopback = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|[a-z0-9-]+\.localhost)$/i;

/** `text` as the address of a preview: HTTPS, or a server on this computer. */
export function previewAddress(text: string) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return;
  }
  if (url.username || url.password) return;
  const local = loopback.test(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && local) ? { url, local } : undefined;
}
