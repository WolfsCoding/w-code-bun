import type { ExpoConfig } from "expo/config";
import { withAndroidManifest } from "expo/config-plugins";

const config: ExpoConfig = {
  name: "W Code",
  slug: "w-code",
  version: "0.1.0",
  icon: "./assets/code.png",
  platforms: ["ios", "android", "web"],
  orientation: "default",
  userInterfaceStyle: "dark",
  backgroundColor: "#191a1c",
  ios: {
    bundleIdentifier: process.env.WCB_MOBILE_ID ?? "dev.wcode.mobile",
    supportsTablet: true,
    infoPlist: {
      // Plain HTTP on the local network only. Everywhere else iOS keeps asking for https.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      NSLocalNetworkUsageDescription: "W Code connects to your computer on your own network.",
    },
  },
  android: {
    package: process.env.WCB_MOBILE_ID ?? "dev.wcode.mobile",
    allowBackup: false,
    // Expo's template asks for these, and the app needs none of them.
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
    ...(process.env.GOOGLE_SERVICES_JSON && { googleServicesFile: process.env.GOOGLE_SERVICES_JSON }),
  },
  web: { bundler: "metro", output: "single", favicon: "../desktop/icons/code.png" },
  extra: process.env.EAS_PROJECT_ID ? { eas: { projectId: process.env.EAS_PROJECT_ID } } : {},
  plugins: [
    ["expo-secure-store", { faceIDPermission: false }],
    [
      "expo-camera",
      {
        cameraPermission:
          "W Code scans the code that your computer shows, and takes photos you attach to a message.",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    // The system's own photo picker needs no permission. Both plugins write the text for the camera.
    [
      "expo-image-picker",
      {
        photosPermission: false,
        cameraPermission:
          "W Code scans the code that your computer shows, and takes photos you attach to a message.",
        microphonePermission: false,
      },
    ],
    "expo-notifications",
  ],
};

// Android can limit plain HTTP by name, not to private addresses. src/core/link.ts does that.
export default withAndroidManifest(config, (mod) => {
  const [application] = mod.modResults.manifest.application ?? [];
  if (application) application.$["android:usesCleartextTraffic"] = "true";
  return mod;
});
