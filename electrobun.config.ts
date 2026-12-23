import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "W Code Bun", identifier: "dev.wcode.bun", version: "0.1.0" },
  release: { updateAuthority: "none" },
  runtime: { exitOnLastWindowClosed: true },
  build: {
    buildFolder: process.env.WCB_VERIFY_BUILD === "1" ? "build/verify" : "build",
    mainProcess: "bun",
    bun: { entrypoint: "apps/desktop/main.ts" },
    copy: { dist: "web", "packages/snapshots/windows": "snapshots" },
  },
} satisfies ElectrobunConfig;
