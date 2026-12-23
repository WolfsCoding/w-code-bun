import type { BunPlugin } from "bun";

// style.css names the font by the path the build copies it to, which the bundler cannot resolve.
export default {
  name: "font",
  setup(build) {
    build.onResolve({ filter: /^\/inter\.woff2$/ }, ({ path }) => ({ path, external: true }));
  },
} satisfies BunPlugin;
