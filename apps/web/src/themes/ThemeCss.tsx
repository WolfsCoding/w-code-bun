import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { commandOf, shownKey } from "@w-code/preferences/keys";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { rich, t } from "../i18n";
import { Row } from "../settings/Controls";
import { Switch } from "../ui/Switch";
import type { SettingsController } from "../settings/preferences";
import { shortcutText } from "../ui/shortcut";

const TRIAL = 15;
let sheet: CSSStyleSheet | undefined;
// An adopted sheet comes after every sheet of the page and ignores @import. The page's
// Content-Security-Policy keeps the rest of it from loading anything from elsewhere.
function apply(css: string) {
  if (!sheet) {
    if (!css) return;
    sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  sheet.replaceSync(css);
}

/** Whether the theme in use shows its own CSS, and the ways to change that. */
function themeCss({ activeTheme: theme, cssTrial, tryCss, write }: SettingsController) {
  const { css } = theme;
  const trial = !!css && !theme.cssOn && cssTrial === theme.id;
  return {
    theme,
    css,
    trial,
    on: !!css && (!!theme.cssOn || trial),
    keep: () => write("device", { customThemes: { [theme.id]: { ...theme, cssOn: true } } }),
    /** New CSS stays off in the saved theme until the user keeps it, so a restart is a way out too. */
    start: () => tryCss(theme.id),
    stop() {
      tryCss(undefined);
      if (theme.cssOn) write("device", { customThemes: { [theme.id]: { ...theme, cssOn: false } } });
    },
  };
}

function Trial({ keep, stop }: { keep: () => void; stop: () => void }) {
  const [left, setLeft] = useState(TRIAL);
  const end = useRef(stop);
  end.current = stop;
  useEffect(() => {
    const until = Date.now() + TRIAL * 1000;
    const timer = setInterval(() => {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      if (seconds > 0) return setLeft(seconds);
      clearInterval(timer);
      end.current();
    }, 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <Modal label={t("Keep this CSS?")} alert className="wc-confirm theme-trial" close={stop}>
      <div className="wc-confirm-copy">
        <h2>{t("Keep this CSS?")}</h2>
        <p>{t("It turns off by itself in {seconds} seconds.", { seconds: left })}</p>
      </div>
      <DialogActions>
        <DialogButton data-initial-focus onClick={stop}>
          {t("Turn off")}
        </DialogButton>
        <DialogButton variant="primary" onClick={keep}>
          {t("Keep")}
        </DialogButton>
      </DialogActions>
    </Modal>
  );
}

/** Puts the CSS of the theme in use on the page. Its shortcut works in any dialog or terminal. */
export function ThemeCss({ controller }: { controller: SettingsController }) {
  const state = themeCss(controller);
  const { css, on, trial } = state;
  const latest = useRef(state);
  latest.current = state;
  useLayoutEffect(() => apply(on ? css! : ""), [on, css]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.repeat || commandOf(event) !== "customCss") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const { css, on, start, stop } = latest.current;
      if (on) stop();
      else if (css) start();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  return trial ? <Trial key={css} keep={state.keep} stop={state.stop} /> : null;
}

/** The switch under the theme library, shown while the theme in use has CSS of its own. */
export function CssRow({ controller }: { controller: SettingsController }) {
  const { theme, css, on, start, stop } = themeCss(controller);
  const key = shownKey("customCss");
  if (!css) return null;
  return (
    <div className="pref-group">
      <Row
        id="customCss"
        title={t("Custom CSS")}
        description={
          <>
            {t("{theme} changes the app with its own CSS.", { theme: theme.name })}{" "}
            {key &&
              rich("{shortcut} turns it off from anywhere, even when the app looks broken.", {
                shortcut: <kbd>{shortcutText(key)}</kbd>,
              })}
          </>
        }
      >
        <Switch label={t("Custom CSS")} checked={on} onChange={(value) => (value ? start() : stop())} />
      </Row>
    </div>
  );
}
