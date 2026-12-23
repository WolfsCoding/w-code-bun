const { join, resolve } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// The app shares W Code's protocol and thread logic, and none of the packages W Code installs.
config.watchFolders = [resolve(__dirname, "../../packages"), resolve(__dirname, "../workbench")];
config.resolver.disableHierarchicalLookup = true;
config.resolver.nodeModulesPaths = [join(__dirname, "node_modules")];
module.exports = config;
