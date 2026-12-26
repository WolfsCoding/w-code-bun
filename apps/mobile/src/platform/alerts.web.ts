import type { AlertData, Alerts } from "../core/phone";

// Stands in for the phone's notifications while the interface is checked, see apps/mobile/scripts/checks/mobile.ts.
export const alerts: Alerts = {
  address: async () => "ExponentPushToken[browser-stand-in]",
  onTap(open) {
    const tell = (event: Event) => open((event as CustomEvent<AlertData>).detail);
    addEventListener("alert-tap", tell);
    return () => removeEventListener("alert-tap", tell);
  },
  hideWhile() {},
  dismiss: async () => {},
};
