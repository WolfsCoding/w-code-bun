// Windows starts this for every w-code: link, whether or not the app is running.
// While a browser sign-in waits, the app keeps its account server's port in the file named
// first, and the sign-in's return link goes there. A prompt link is left in the profile, which
// holds that file, and the app is started when it does not take the link. Others are dropped.
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [waiting, link, ...extra] = process.argv.slice(2);
const callback = "w-code://w-code.wc-threads/clerk-callback?";
// A prompt, or a thread that is copied as a link.
const prompt = /^w-code:\/\/(?:new\/?\?[^\r\n"]+|thread\/[\w-]{1,100}\/?)$/i;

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
} else if (waiting && !extra.length && prompt.test(link)) {
  const profile = dirname(waiting);
  const file = join(profile, "links", crypto.randomUUID());
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, link, { mode: 0o600 });
  // The app reads only whole files.
  renameSync(file, file + ".link");
  for (let i = 0; i < 20 && existsSync(file + ".link"); i++) await Bun.sleep(100);
  const app = join(dirname(process.execPath), "launcher.exe");
  if (existsSync(file + ".link") && existsSync(app))
    Bun.spawn([app], {
      cwd: dirname(app),
      env: { ...process.env, WCB_PROFILE: profile },
      stdio: ["ignore", "ignore", "ignore"],
      // Windows would end it together with this process.
      detached: true,
    }).unref();
}
