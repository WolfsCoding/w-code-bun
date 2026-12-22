// Windows starts this for a w-code: link while a browser sign-in is waiting.
// It hands the link to the account server and does nothing else.
const [port, url] = process.argv.slice(2);
if (
  /^\d{4,5}$/.test(port ?? "") &&
  url?.startsWith("w-code://w-code.wc-threads/clerk-callback?") &&
  url.length <= 8192 &&
  !/[#\r\n"]/.test(url)
) {
  await fetch("http://127.0.0.1:" + port + "/callback", {
    method: "POST",
    body: url,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}
