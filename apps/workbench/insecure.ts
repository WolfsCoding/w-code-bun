// Over plain HTTP on a local network the browser leaves these out.
crypto.randomUUID ??= () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-") as ReturnType<Crypto["randomUUID"]>;
};
if (!navigator.clipboard)
  Object.defineProperty(navigator, "clipboard", {
    value: {
      async writeText(text: string) {
        const field = document.createElement("textarea");
        field.value = text;
        field.style.position = "fixed";
        // A modal dialog makes the rest of the page inert.
        (document.querySelector("dialog[open]") ?? document.body).append(field);
        const focused = document.activeElement;
        field.select();
        const copied = document.execCommand("copy");
        field.remove();
        if (focused instanceof HTMLElement) focused.focus();
        if (!copied) throw Error("The browser did not allow copying.");
      },
      async readText() {
        throw Error("The browser only allows pasting with the keyboard here.");
      },
    },
  });
export {};
