import { videoChunks } from "../../../packages/devices";

/** Splits the stream into its parts. Each is its length in four bytes, its kind and the video. */
async function* parts(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let left = new Uint8Array(0);
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    const all = new Uint8Array(left.length + value.length);
    all.set(left);
    all.set(value, left.length);
    left = all;
    while (left.length >= 5) {
      const end = 5 + new DataView(left.buffer, left.byteOffset).getUint32(0);
      if (left.length < end) break;
      yield { kind: left[4], data: left.subarray(5, end) };
      left = left.subarray(end);
    }
  }
}

/** The codec as the video itself names it, in the three bytes that begin its settings. */
function codecOf(data: Uint8Array) {
  for (let i = 0; i + 6 < data.length; i++)
    if (!data[i] && !data[i + 1] && data[i + 2] === 1 && (data[i + 3] & 31) === 7)
      return (
        "avc1." +
        Array.from(data.subarray(i + 4, i + 7), (byte) => byte.toString(16).padStart(2, "0")).join("")
      );
}

/**
 * Shows live video until it ends, each frame with the quarter turns clockwise that put it upright.
 * Answers whether there was a picture.
 */
export async function playVideo(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  show: (frame: VideoFrame, turns: number) => void,
) {
  /** The last picture, which a turn shows again. */
  let shown: VideoFrame | undefined;
  let turns = 0;
  let codec: string | undefined;
  let count = 0;
  const decoder = new VideoDecoder({
    output(frame) {
      shown?.close();
      shown = frame;
      show(frame, turns);
    },
    error: () => void reader.cancel().catch(() => {}),
  });
  try {
    for await (const { kind, data } of parts(reader)) {
      if (kind === videoChunks.turns) {
        turns = data[0];
        if (shown) show(shown, turns);
        continue;
      }
      const key = kind === videoChunks.key;
      const next = key ? codecOf(data) : undefined;
      if (next && next !== codec) decoder.configure({ codec: (codec = next), optimizeForLatency: true });
      // A decoder that falls behind starts again with a new picture.
      if (decoder.state !== "configured" || decoder.decodeQueueSize > 60) break;
      decoder.decode(
        new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: count++ * 1000, data }),
      );
    }
  } finally {
    void reader.cancel().catch(() => {});
    if (decoder.state !== "closed") decoder.close();
    shown?.close();
  }
  return !!shown;
}
