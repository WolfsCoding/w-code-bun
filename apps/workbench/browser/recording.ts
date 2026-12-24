import { useEffect, useState } from "react";
import { browser } from "./client";

const rate = 30;
const longestEdge = 2560;
// The first ones open in every player. A browser without an H.264 encoder makes a WebM.
const types = [
  "video/mp4;codecs=avc1",
  "video/mp4;codecs=avc1.640028",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
];
const type = globalThis.MediaRecorder && types.find((type) => MediaRecorder.isTypeSupported(type));
export const canRecord = !!type;

/** Whether the shown page is being recorded, which the user and an agent can change. */
export function useRecording() {
  const [recording, record] = useState(false);
  useEffect(
    () => browser.listen((event) => event.type === "recording" && record(event.on && canRecord)),
    [],
  );
  return [recording, record] as const;
}

/** Records what a canvas shows until the returned function is called. The host writes the file. */
export function record(source: HTMLCanvasElement, tab: string) {
  // A video keeps the size it starts with, so a page that is resized later is fitted into it.
  const shrink = Math.min(1, longestEdge / Math.max(source.width, source.height));
  const even = (edge: number) => Math.max(2, Math.floor((edge * shrink) / 2) * 2);
  const canvas = document.createElement("canvas");
  const { width, height } = Object.assign(canvas, {
    width: even(source.width),
    height: even(source.height),
  });
  const context = canvas.getContext("2d", { alpha: false })!;
  function draw() {
    const fit = Math.min(width / source.width, height / source.height);
    const w = source.width * fit;
    const h = source.height * fit;
    context.fillRect(0, 0, width, height);
    context.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  }
  draw();
  // The stream only moves on with a draw, and a page at rest has none of its own.
  const timer = setInterval(draw, 1000 / rate);
  const stream = canvas.captureStream(rate);
  const recorder = new MediaRecorder(stream, {
    mimeType: type,
    videoBitsPerSecond: Math.max(2_500_000, Math.round(width * height * rate * 0.05)),
  });
  recorder.ondataavailable = ({ data }) => {
    for (let at = 0; at < data.size; at += 512 * 1024) browser.send(data.slice(at, at + 512 * 1024));
  };
  recorder.onstop = () => {
    clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
    browser.send({ type: "recorded" });
  };
  browser.send({ type: "record", tab, format: type!.startsWith("video/mp4") ? "mp4" : "webm" });
  recorder.start(1000);
  return () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
}
