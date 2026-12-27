import type { ElectrobunConfig } from "electrobun";
import { macIconSet } from "./scripts/macIconSet";
import { release } from "./src/release";

const nightly = process.env.ELECTROBUN_BUILD_ENV === "canary";
const preview = process.env.WCB_RELEASE_VERSION?.includes("-preview.");
const icon = nightly ? "icons/nightly" : "icons/code";

export default {
  app: {
    name: "W Code Bun",
    identifier: preview ? "dev.wcode.bun.preview" : "dev.wcode.bun",
    version: process.env.WCB_RELEASE_VERSION || "0.1.0",
  },
  release: preview
    ? { updateAuthority: "none" }
    : {
        updateAuthority: "direct",
        baseUrl: nightly ? release.nightlyFeed : release.feed,
        generatePatch: false,
      },
  runtime: { exitOnLastWindowClosed: true },
  scripts: { postBuild: "scripts/windowsProcessName.ts" },
  build: {
    buildFolder: process.env.WCB_VERIFY_BUILD === "1" ? "build/verify" : "build",
    mainProcess: "bun",
    bun: { entrypoint: "src/main.ts" },
    copy: {
      "../../dist": "web",
      "../../packages/snapshots/src/windows": "snapshots",
      [icon + ".ico"]: "web/code.ico",
      [icon + ".png"]: "web/code.png",
      // The bundled title bar and favicon use the same URL on both tracks.
      ...(nightly && { "icons/nightly.svg": "web/code.svg" }),
    },
    mac: { icons: process.platform === "darwin" ? macIconSet(icon) : undefined },
    linux: { icon: icon + ".png" },
    // Each start serves the page from another port, so WebView2 would ask again every time.
    win: { icon: icon + ".ico", autoGrantPermissions: ["notifications"] },
  },
} satisfies ElectrobunConfig;
