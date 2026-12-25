import { getDefaultConfig } from "expo/metro-config";

// Expo loads this file as CommonJS, which has no import.meta.
const config = getDefaultConfig(__dirname);
// Its package.json names a file for browsers that it does not contain.
const xterm = "@xterm/headless";
config.resolver.resolveRequest = (context, name, platform) =>
  context.resolveRequest(
    context,
    name === xterm ? xterm + "/lib-headless/xterm-headless.js" : name,
    platform,
  );
export default config;
