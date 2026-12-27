import type { Preferences } from "@w-code/preferences";
import { call } from "../app/api";
import type { ThreadNews } from "../ui/Notices";

export async function enableAlerts(mode: string) {
  if (mode.includes("sound") && typeof AudioContext !== "undefined") {
    try {
      // Unlock playback while the selection still counts as a user gesture.
      void (audio ??= new AudioContext()).resume().catch(() => {});
    } catch {
      // A system notification can still work without an audio device.
    }
  }
  if (!mode.includes("notifications")) return;
  if (typeof Notification === "undefined" || !window.isSecureContext)
    throw Error(
      "Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.",
    );
  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    throw Error("Notifications are unavailable in this browser. Sound only is still available.");
  }
  if (permission !== "granted")
    throw Error(
      "Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.",
    );
}

let audio: AudioContext | undefined;
const clips = new Map<string, Promise<AudioBuffer>>();
const playingUntil = new Map<string, number>();

const wants = (prefs: Preferences, news: ThreadNews, kind: "sound" | "notifications") =>
  prefs.notificationMode.includes(kind) && !(prefs.alertsWhenNeeded && news === "done");

/** One sound says a thread is done, another that it needs the user. `front`: W Code has the focus. */
export async function playAlert(prefs: Preferences, news: ThreadNews, front: boolean) {
  if (!wants(prefs, news, "sound") || (front && !prefs.soundInFront)) return;
  // Before the user's first click or key the browser would hold the sound back until then.
  if (typeof AudioContext === "undefined" || !navigator.userActivation?.hasBeenActive) return;
  const file = news === "done" ? "alert-done.mp3" : "alert-needs-you.mp3";
  try {
    const player = (audio ??= new AudioContext());
    await player.resume();
    let clip = clips.get(file);
    if (!clip) {
      clip = fetch("/" + file)
        .then((response) => response.arrayBuffer())
        .then((data) => player.decodeAudioData(data));
      clips.set(file, clip);
    }
    const buffer = await clip;
    // Several threads that end at once make one sound.
    if (player.currentTime < (playingUntil.get(file) ?? 0)) return;
    playingUntil.set(file, player.currentTime + buffer.duration);
    const source = player.createBufferSource();
    source.buffer = buffer;
    source.connect(player.destination);
    source.start();
  } catch {
    clips.delete(file);
  }
}

/** The threads with news since W Code last had the focus, with what the system shows of them. */
const waiting = new Map<string, Notification | undefined>();
let counted = 0;

function badge(count: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#e5484d";
  context.beginPath();
  context.arc(32, 32, 30, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "white";
  context.font = `600 ${count > 9 ? 34 : 46}px "Segoe UI", sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(count > 9 ? "9+" : String(count), 32, 35);
  return canvas.toDataURL("image/png").split(",")[1];
}
function count() {
  if (counted === waiting.size) return;
  counted = waiting.size;
  // Only the desktop app has a place for it.
  call("windowBadge", counted, counted ? badge(counted) : undefined).catch(() => {});
}

/** The user has seen the news of this thread, or of all. */
export function readAlerts(id?: string) {
  for (const [thread, alert] of waiting) {
    if (id !== undefined && id !== thread) continue;
    alert?.close();
    waiting.delete(thread);
  }
  count();
}
const readAll = () => readAlerts();

/** Tells about a thread while W Code is in the background. */
export async function threadAlert(
  prefs: Preferences,
  { id, message, news }: { id: string; message: string; news: ThreadNews },
  open: () => void,
) {
  if (!wants(prefs, news, "notifications")) return;
  waiting.set(id, waiting.get(id));
  window.addEventListener("focus", readAll, { once: true });
  count();
  if (typeof Notification === "undefined") return;
  // The desktop app has another address after each start, and gets the permission again there.
  if ((await Notification.requestPermission()) !== "granted" || !waiting.has(id)) return;
  waiting.get(id)?.close();
  const alert = new Notification("W Code", {
    body: message,
    icon: "/code.svg",
    silent: true,
    // With the tag of an earlier one it would take its place without showing up again.
    tag: crypto.randomUUID(),
    // Windows forgets who to tell about a click once the alert is in the notification center.
    requireInteraction: news === "done" && navigator.userAgent.includes("Windows"),
  });
  waiting.set(id, alert);
  alert.onclick = () => {
    window.focus();
    open();
    readAlerts(id);
  };
}
