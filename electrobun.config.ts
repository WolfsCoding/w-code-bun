import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "W Code Bun", identifier: "dev.wcode.bun", version: "0.1.0" },
  release: { updateAuthority: "none" },
  runtime: { exitOnLastWindowClosed: true },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "apps/desktop/main.ts" },
    copy: { dist: "web" },
  },
} satisfies ElectrobunConfig;
