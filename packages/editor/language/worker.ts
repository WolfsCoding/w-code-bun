/** Starts a worker from a gzipped script that the build put beside the page. */
export async function startWorker(asset: string, name: string) {
  const response = await fetch(new URL(asset, import.meta.url), {
    mode: "same-origin",
    redirect: "error",
  });
  if (!response.ok || !response.body) throw Error("Language asset unavailable");
  const bytes = await new Response(
    response.body.pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  const url = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  try {
    return new Worker(url, { name });
  } finally {
    URL.revokeObjectURL(url);
  }
}
export const workers = () => typeof Worker !== "undefined" && typeof DecompressionStream !== "undefined";
