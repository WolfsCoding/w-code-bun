// xterm reads both when it loads, and React Native has neither.
if (typeof navigator.userAgent !== "string") Object.assign(navigator, { userAgent: "", platform: "" });
