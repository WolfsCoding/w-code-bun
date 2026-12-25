import type { BunPlugin } from "bun";

const tsx = new Bun.Transpiler({ loader: "tsx" });
/** False for a mistake, which Bun reports, and for `<T>() =>`, which a .tsx file cannot have. */
function isTsx(code: string) {
  try {
    tsx.scan(code);
    return true;
  } catch {
    return false;
  }
}

export default {
  name: "dev",
  setup(build) {
    // style.css names the font by the path the build copies it to, which the bundler cannot resolve.
    build.onResolve({ filter: /^\/inter\.woff2$/ }, ({ path }) => ({ path, external: true }));
    build.onLoad({ filter: /^(?!.*node_modules).*\.tsx?$/ }, async ({ path }) => {
      const file = Bun.file(path);
      let contents = await file.text();
      // A save can empty the file first. Without its imports Bun forgets the packages only this file
      // uses, and then sends the page second copies, which do not work with the first ones.
      for (let tries = 0; !contents && tries < 10; tries++) {
        await Bun.sleep(20);
        contents = await file.text();
      }
      // Bun only tells React which hooks a file has when it is a .tsx file. After a change to a hook
      // in a .ts file, React would keep the state of the old one and crash.
      const hooks = /\bfunction use[A-Z]/.test(contents) && isTsx(contents);
      return { contents, loader: path.endsWith(".tsx") || hooks ? "tsx" : "ts" };
    });
  },
} satisfies BunPlugin;
