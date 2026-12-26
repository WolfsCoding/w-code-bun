import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import type { AlertData, Alerts } from "../core/phone";

/** Alerts come from outside, so what they carry is checked. */
function dataOf({ request }: Notifications.Notification): AlertData | undefined {
  const { host, thread } = request.content.data ?? {};
  if (typeof host === "string" && typeof thread === "string") return { host, thread };
}

// The alerts have no buttons: whoever answers an agent has unlocked the phone and sees the request.
export const alerts: Alerts = {
  async address() {
    if (Platform.OS === "android")
      await Notifications.setNotificationChannelAsync("agents", {
        name: "Agents",
        importance: Notifications.AndroidImportance.HIGH,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
    const { granted } = await Notifications.requestPermissionsAsync();
    if (!granted) throw Error("Alerts are off for W Code in this phone's settings.");
    const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;
    if (typeof projectId !== "string")
      throw Error("This build of the app has no push service set up. See docs/mobile.md.");
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  },
  onTap(open) {
    const tell = ({ notification, actionIdentifier }: Notifications.NotificationResponse) => {
      const data = dataOf(notification);
      if (data && actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) open(data);
    };
    const first = Notifications.getLastNotificationResponse();
    if (first) {
      tell(first);
      Notifications.clearLastNotificationResponse();
    }
    const subscription = Notifications.addNotificationResponseReceivedListener(tell);
    return () => subscription.remove();
  },
  hideWhile(isShown) {
    Notifications.setNotificationHandler({
      async handleNotification(notification) {
        const data = dataOf(notification);
        const show = !data || !isShown(data);
        return {
          shouldShowBanner: show,
          shouldShowList: show,
          shouldPlaySound: show,
          shouldSetBadge: false,
        };
      },
    });
  },
  async dismiss(is) {
    for (const notification of await Notifications.getPresentedNotificationsAsync()) {
      const data = dataOf(notification);
      if (data && is(data))
        await Notifications.dismissNotificationAsync(notification.request.identifier);
    }
  },
};
