const { join, resolve } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// The app shares W Code's protocol and thread logic, and none of the packages W Code installs.
config.watchFolders = [resolve(__dirname, "../../packages"), resolve(__dirname, "../workbench")];
config.resolver.disableHierarchicalLookup = true;
config.resolver.nodeModulesPaths = [join(__dirname, "node_modules")];
// Its package.json names a file for browsers that it does not contain.
const xterm = "@xterm/headless";
config.resolver.resolveRequest = (context, name, platform) =>
  context.resolveRequest(
    context,
    name === xterm ? xterm + "/lib-headless/xterm-headless.js" : name,
    platform,
  );
module.exports = config;
