// Windows starts this for every w-code: link, whether or not the app is running.
// While a browser sign-in waits, the app keeps its account server's port in the file named
// first, and the sign-in's return link goes there. Every other link is dropped.
const [waiting, link, ...extra] = process.argv.slice(2);
const callback = "w-code://w-code.wc-threads/clerk-callback?";

function expected() {
  if (!waiting || extra.length || !link?.startsWith(callback)) return false;
  if (link.length > 8192 || /[#\r\n"]/.test(link)) return false;
  const names = [...new URLSearchParams(link.slice(callback.length)).keys()];
  return (
    names.includes("__clerk_oauth_attempt") &&
    new Set(names).size === names.length &&
    names.every((name) => /^(__clerk_[a-z_]+|rotating_token_nonce|created_session_id)$/.test(name))
  );
}

if (expected()) {
  const port = await Bun.file(waiting)
    .text()
    .catch(() => "");
  if (/^\d{4,5}$/.test(port))
    await fetch("http://127.0.0.1:" + port + "/callback", {
      method: "POST",
      body: link,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
}
