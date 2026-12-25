import type { AlertData, Alerts } from "../core/phone";

// Stands in for the phone's notifications while the interface is checked, see apps/mobile/scripts/checks/mobile.ts.
export const alerts: Alerts = {
  address: async () => "ExponentPushToken[browser-stand-in]",
  onTap: (open) =>
    addEventListener("alert-tap", (event) => open((event as CustomEvent<AlertData>).detail)),
  hideWhile() {},
  dismiss: async () => {},
};
