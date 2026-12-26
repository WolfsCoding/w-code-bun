import { Tray } from "electrobun/main/tray";

/**
 * An icon in the notification area that comes and goes with the window behind it. It has no menu,
 * because Electrobun 2.0.8 shows one on Windows but never tells what was picked in it.
 */
export function trayIcon(image: string, open: () => void) {
  let tray: Tray | undefined;
  return {
    /** Tells whether the icon is there now. The system may have no place for one. */
    show() {
      if (tray) tray.setVisible(true);
      else {
        tray = new Tray({ title: "W Code Bun", image, template: false });
        tray.on("tray-clicked", open);
      }
      return tray.visible;
    },
    /** Tells whether the icon was there. */
    hide() {
      const shown = !!tray?.visible;
      tray?.setVisible(false);
      return shown;
    },
    remove() {
      tray?.remove();
      tray = undefined;
    },
  };
}
