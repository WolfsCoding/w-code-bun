import { statSync } from "node:fs";
import { assetPath } from "../../packages/host";

// T3's DesktopCustomFrontend treats index.html as the build completion marker.
// Sampling its version also follows atomic directory replacements on Windows.
export function watchFrontend(directory: string, reload: () => void) {
  function version() {
    try {
      const file = statSync(assetPath(directory, "index.html"));
      return [file.ino, file.mtimeMs, file.size].join("/");
    } catch {
      return undefined;
    }
  }
  let loaded = version();
  let pending: string | undefined;
  const timer = setInterval(() => {
    const next = version();
    if (next && next !== loaded && next === pending) {
      loaded = next;
      reload();
    }
    pending = next;
  }, 300);
  return () => clearInterval(timer);
}
