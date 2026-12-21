import type { Preferences } from "../../../packages/preferences";

let audio: AudioContext | undefined;
export async function enableAlerts(mode: string) {
  if (mode.includes("sound") && typeof AudioContext !== "undefined") {
    audio ??= new AudioContext();
    await audio.resume();
  }
  if (mode.includes("notifications")) {
    if (typeof Notification === "undefined" || !window.isSecureContext)
      throw Error("Notifications are unavailable here. Sound only is still available.");
    if ((await Notification.requestPermission()) !== "granted")
      throw Error("Allow notifications in browser or system settings, then choose this option again.");
  }
}

export function threadAlert(prefs: Preferences, message: string, id: string, open: () => void) {
  const mode = prefs.notificationMode;
  if (mode.includes("sound") && typeof AudioContext !== "undefined") {
    audio ??= new AudioContext();
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = 660;
    volume.gain.value = 0.08;
    volume.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.35);
    tone.connect(volume).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.36);
  }
  if (
    mode.includes("notifications") &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted"
  ) {
    const alert = new Notification("W Code", { body: message, silent: true, tag: id });
    alert.onclick = () => {
      window.focus();
      open();
      alert.close();
    };
  }
}
