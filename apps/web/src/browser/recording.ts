import { useEffect, useState } from "react";
import type { RecordingInput } from "@w-code/browser/types";
import type { Preferences } from "@w-code/preferences";
import { browser } from "./client";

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
export function record(source: HTMLCanvasElement, tab: string, preferences: Preferences) {
  const {
    browserRecordingFrameRate: rate,
    browserRecordingShowKeyPresses: keys,
    browserRecordingShowMousePresses: mouse,
  } = preferences;
  // A video keeps the size it starts with, so a page that is resized later is fitted into it.
  const shrink = Math.min(1, longestEdge / Math.max(source.width, source.height));
  const even = (edge: number) => Math.max(2, Math.floor((edge * shrink) / 2) * 2);
  const canvas = document.createElement("canvas");
  const { width, height } = Object.assign(canvas, {
    width: even(source.width),
    height: even(source.height),
  });
  const context = canvas.getContext("2d", { alpha: false })!;
  // Draw only into the video, leaving the page, screenshots and markup untouched.
  let key: { label: string; width: number; until: number } | undefined;
  let ring: (Extract<RecordingInput, { kind: "pointer" }> & { released: number }) | undefined;
  const color = getComputedStyle(source).getPropertyValue("--accent").trim() || "#5b9aff";
  const unlisten = browser.listen((event) => {
    if (event.type !== "recordingInput" || event.tab !== tab) return;
    const { input } = event;
    if (input.kind === "key" && keys) {
      if (input.held) key = { ...input, until: Infinity };
      else if (key) key.until = performance.now() + 900;
    } else if (input.kind === "pointer" && mouse) {
      ring = { ...input, released: performance.now() };
    }
  });
  function draw() {
    const fit = Math.min(width / source.width, height / source.height);
    const w = source.width * fit;
    const h = source.height * fit;
    context.fillRect(0, 0, width, height);
    context.save();
    context.translate((width - w) / 2, (height - h) / 2);
    context.drawImage(source, 0, 0, w, h);
    const now = performance.now();
    if (ring && (ring.held || now < ring.released + 600)) {
      const progress = ring.held ? 0 : (now - ring.released) / 600;
      context.save();
      context.scale(w / ring.width, h / ring.height);
      context.strokeStyle = context.fillStyle = color;
      context.lineWidth = 2;
      context.beginPath();
      context.arc(ring.x, ring.y, 20 + progress * 10, 0, 2 * Math.PI);
      context.globalAlpha = 0.135 * (1 - progress);
      context.fill();
      context.globalAlpha = 0.9 * (1 - progress);
      context.stroke();
      context.restore();
    }
    if (key && now < key.until && key.label) {
      const scale = w / key.width;
      context.translate(w / 2, h);
      context.scale(scale, scale);
      context.font = "500 26px system-ui, sans-serif";
      const badge = Math.min(key.width - 32, context.measureText(key.label).width + 36);
      context.fillStyle = "rgba(32,32,34,.86)";
      context.beginPath();
      context.roundRect(-badge / 2, -78, badge, 54, 14);
      context.fill();
      context.fillStyle = "white";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(key.label, 0, -51, badge - 24);
    }
    context.restore();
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
  browser.send({
    type: "record",
    tab,
    format: type!.startsWith("video/mp4") ? "mp4" : "webm",
    keys,
    mouse,
  });
  recorder.start(1000);
  return () => {
    unlisten();
    if (recorder.state !== "inactive") recorder.stop();
  };
}
